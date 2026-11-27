import { spawnSync } from 'node:child_process';

export interface KillTreeOptions {
  /** Windows 下 /F 强制终止；POSIX 下忽略该字段。 */
  force?: boolean;
  /** 可注入目标平台，便于在非 Windows 环境验证分支走向。 */
  platform?: NodeJS.Platform;
}

/**
 * 终止进程及其所有子孙进程。
 *
 * 为什么不能直接用 `child.kill()`：
 * - POSIX：只会杀掉直接子进程，孙进程（例如 `npm test` 拉起的 node 进程）会残留并继续占用端口。
 * - Windows：没有 POSIX 进程组概念，必须借助 taskkill /T 或 Job Object。
 *
 * 前提：用 spawn 启动进程时必须以 `detached: true` 创建独立进程组，
 * 否则 `process.kill(-pid)` 会打到父进程组，可能误伤自己。
 *
 * 返回值表示「是否发出了终止命令」。在非 Windows 环境注入 `platform: 'win32'` 时，
 * 因缺少 taskkill 会返回 false —— 这是测试可覆盖的部分；
 * 真正「杀干净没有」只能在 Windows 上确认。
 */
export function killTree(pid: number, options: KillTreeOptions = {}): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;

  const platform = options.platform ?? process.platform;

  if (platform === 'win32') {
    const args = ['/pid', String(pid), '/T'];
    if (options.force !== false) args.push('/F');
    const result = spawnSync('taskkill', args, { stdio: 'ignore' });
    return result.error === undefined;
  }

  const signal: NodeJS.Signals = options.force === false ? 'SIGTERM' : 'SIGKILL';
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    // 进程组不存在时回退到单进程，避免因 PID 已退出而抛错。
    try {
      process.kill(pid, signal);
      return true;
    } catch {
      return false;
    }
  }
}

/** 进程是否仍然存活。用于超时后确认清理是否生效。 */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
