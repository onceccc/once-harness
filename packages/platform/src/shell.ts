import type { ShellDescriptor } from '@once-harness/core';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export type SupportedPlatform = 'darwin' | 'win32' | 'linux' | 'unknown';

export interface DetectShellOptions {
  platform?: SupportedPlatform;
  env?: NodeJS.ProcessEnv;
}

/**
 * 探测当前平台的 Shell。
 *
 * 这是全系统唯一允许出现 `process.platform` 分支的地方（连同 killTree）。
 * 其余代码只使用返回的 ShellDescriptor，不得自行判断平台。
 *
 * 为什么不能硬编码 bash：Windows 上通常不存在 bash；macOS 自 Catalina 起默认是 zsh，
 * 且登录 shell 才加载用户 PATH——用 `-lc` 而非 `-c` 就是为了拿到与用户终端一致的 PATH。
 */
export function detectShell(options: DetectShellOptions = {}): ShellDescriptor {
  const platform = options.platform ?? (process.platform as SupportedPlatform);
  const env = options.env ?? process.env;

  if (platform === 'win32') {
    const pwsh = findExecutable('pwsh', env, platform);
    if (pwsh) {
      return {
        platform,
        kind: 'pwsh',
        executable: pwsh,
        buildArgs: (script) => ['-NoProfile', '-NonInteractive', '-Command', script],
      };
    }
    const powershell = findExecutable('powershell', env, platform) ?? 'powershell.exe';
    return {
      platform,
      kind: 'powershell',
      executable: powershell,
      buildArgs: (script) => ['-NoProfile', '-NonInteractive', '-Command', script],
    };
  }

  if (platform === 'darwin') {
    return {
      platform,
      kind: 'zsh',
      executable: '/bin/zsh',
      buildArgs: (script) => ['-lc', script],
    };
  }

  const shellPath = env.SHELL ?? '/bin/bash';
  return {
    platform,
    kind: shellPath.includes('zsh') ? 'zsh' : 'bash',
    executable: shellPath,
    buildArgs: (script) => ['-lc', script],
  };
}

/**
 * 在 PATH 中查找可执行文件，避免为探测引入 `which` 子进程。
 *
 * 扩展名列表按**目标平台**决定，不能用宿主平台的 `process.platform`：
 * 否则在 macOS 上探测 Windows 分支时会漏掉 `.exe`，导致测试与真实行为不一致。
 */
function findExecutable(name: string, env: NodeJS.ProcessEnv, platform: SupportedPlatform): string | null {
  const pathValue = env.PATH ?? env.Path ?? '';
  if (!pathValue) return null;
  const extensions = platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    for (const ext of extensions) {
      const candidate = join(dir, `${name}${ext}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}
