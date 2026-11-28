/** 进程树终止：POSIX 进程组 + Windows taskkill /T。 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { currentPlatform, type AnyPlatform } from './platform.js';

const execFileAsync = promisify(execFile);

export interface KillTreeOptions {
  signal?: NodeJS.Signals;
  timeoutMs?: number;
  platform?: AnyPlatform;
}

export interface KillTreeResult {
  ok: boolean;
  method: 'group' | 'tree' | 'process';
  error?: string;
}

export async function killTree(pid: number, options: KillTreeOptions = {}): Promise<KillTreeResult> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, method: 'process', error: `无效 pid: ${String(pid)}` };
  }
  const platform = options.platform ?? currentPlatform();
  if (platform === 'win32') {
    return killWindowsTree(pid, options.timeoutMs ?? 5000);
  }
  return killPosixTree(pid, options.signal ?? 'SIGTERM');
}

/** 用 signal 0 探测进程是否存在；EPERM 表示存在但无权限。 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function killPosixTree(pid: number, signal: NodeJS.Signals): KillTreeResult {
  try {
    process.kill(-pid, signal);
    return { ok: true, method: 'group' };
  } catch (groupError) {
    if (!isProcessAlive(pid)) return { ok: true, method: 'group' };
    try {
      process.kill(pid, signal);
      return { ok: true, method: 'process' };
    } catch (err) {
      if (!isProcessAlive(pid)) return { ok: true, method: 'process' };
      return {
        ok: false,
        method: 'process',
        error: errorMessage(err) || errorMessage(groupError),
      };
    }
  }
}

async function killWindowsTree(pid: number, timeoutMs: number): Promise<KillTreeResult> {
  try {
    await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      timeout: timeoutMs,
      windowsHide: true,
    });
  } catch (err) {
    // taskkill 在进程已退出时返回非零；以真实存活状态为准。
    if (!isProcessAlive(pid)) return { ok: true, method: 'tree' };
    return { ok: false, method: 'tree', error: errorMessage(err) };
  }
  return { ok: true, method: 'tree' };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
