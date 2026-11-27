type Platform = NodeJS.Platform;

/**
 * 子进程环境变量构造。
 *
 * Windows 控制台默认代码页可能是 GBK/CP936，直接执行 python、go 等命令时
 * 输出会被按本地代码页编码，导致内核收到的字符串乱码。
 * 这里强制 UTF-8，并在命令前插入代码页切换。
 */
export function buildChildEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    LANG: process.env.LANG ?? 'C.UTF-8',
    LC_ALL: process.env.LC_ALL ?? 'C.UTF-8',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    ...extra,
  };
}

/**
 * Windows 下为脚本前置代码页切换。
 *
 * 注意：这只能影响 cmd 与部分程序，无法改变已启动进程的代码页，
 * 因此 buildChildEnv 的 UTF-8 变量仍是主要手段，两者配合使用。
 *
 * `platform` 可注入，便于在非 Windows 环境验证前缀构造是否正确。
 */
export function wrapForUtf8(
  script: string,
  kind: 'cmd' | 'powershell' | 'pwsh' | 'bash' | 'zsh',
  platform: Platform = process.platform,
): string {
  if (platform !== 'win32') return script;

  // PowerShell 7（pwsh）默认就是 UTF-8，不需要任何干预。
  // 实测（GitHub Actions windows-latest）：设置 [Console]::OutputEncoding 会让
  // stdout 捕获为空，命令输出完全丢失。这是早期版本「一刀切」包装造成的真实缺陷。
  if (kind === 'pwsh') return script;

  if (kind === 'cmd') return `chcp 65001 > nul & ${script}`;

  // Windows PowerShell 5.1 的默认代码页不是 UTF-8，必须显式设置。
  return `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${script}`;
}
