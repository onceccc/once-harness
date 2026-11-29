/** Shell 探测：POSIX 登录 shell / Windows pwsh → powershell → cmd。 */

import { statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { currentPlatform, type AnyPlatform } from './platform.js';

export type ShellKind = 'zsh' | 'bash' | 'sh' | 'pwsh' | 'powershell' | 'cmd' | 'unknown';

export interface ShellInfo {
  kind: ShellKind;
  path: string;
  platform: AnyPlatform;
  /** 原样构造 argv；UTF-8 前缀由 buildShellInvocation 负责。 */
  args(command: string): string[];
}

export interface DetectShellOptions {
  platform?: AnyPlatform;
  env?: NodeJS.ProcessEnv;
  isFile?: (path: string) => boolean;
}

const POSIX_KINDS: readonly ShellKind[] = ['zsh', 'bash', 'sh'];

export function detectShell(options: DetectShellOptions = {}): ShellInfo {
  const platform = options.platform ?? currentPlatform();
  const env = options.env ?? process.env;
  const isFile = options.isFile ?? defaultIsFile;

  if (platform === 'win32') {
    const pwsh = findExecutable('pwsh', env, isFile, platform);
    if (pwsh) return windowsShell('pwsh', pwsh, platform);
    const powershell = findExecutable('powershell', env, isFile, platform);
    if (powershell) return windowsShell('powershell', powershell, platform);
    const cmd = findExecutable('cmd', env, isFile, platform) ?? 'cmd.exe';
    return windowsShell('cmd', cmd, platform);
  }

  const envShell = env.SHELL;
  if (envShell && isFile(envShell)) {
    const kind = posix.basename(envShell) as ShellKind;
    if (POSIX_KINDS.includes(kind)) return posixShell(kind, envShell, platform);
  }
  for (const kind of POSIX_KINDS) {
    const found = findExecutable(kind, env, isFile, platform);
    if (found) return posixShell(kind, found, platform);
  }
  return posixShell('sh', '/bin/sh', platform);
}

/** 按 PATH / PATHEXT 查找可执行文件；不启动子进程。 */
export function findExecutable(
  name: string,
  env: NodeJS.ProcessEnv,
  isFile: (path: string) => boolean,
  platform: AnyPlatform = currentPlatform(),
): string | undefined {
  if (platform === 'win32') {
    const extensions = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
      .split(';')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    const hasExtension = hasFileExtension(name);
    const names = hasExtension ? [name] : extensions.map((ext) => `${name}${ext}`);
    const pathValue = env.PATH ?? env.Path ?? '';
    for (const dir of pathValue.split(';').filter((item) => item.length > 0)) {
      for (const candidate of names) {
        const full = win32.isAbsolute(candidate) ? candidate : win32.join(dir, candidate);
        if (isFile(full)) return full;
      }
    }
    return undefined;
  }

  if (posix.isAbsolute(name)) return isFile(name) ? name : undefined;
  const pathValue = env.PATH ?? '';
  const dirs = pathValue.split(posix.delimiter).filter((item) => item.length > 0);
  for (const dir of [...dirs, '/usr/bin', '/bin']) {
    const candidate = posix.join(dir, name);
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

/**
 * 判断路径末段是否带扩展名（点 + 至少一个字符）。
 * 用索引查找代替 `/\.[^\\/]+$/`：该正则在以分隔符结尾的长串输入上会回溯放大。
 */
function hasFileExtension(name: string): boolean {
  const separator = Math.max(name.lastIndexOf('\\'), name.lastIndexOf('/'));
  const segment = name.slice(separator + 1);
  const dot = segment.lastIndexOf('.');
  return dot >= 0 && dot < segment.length - 1;
}

export interface ShellInvocationOptions {
  /** 默认 true：Windows 下强制 UTF-8 代码页/输出编码。 */
  utf8?: boolean;
}

export interface ShellInvocation {
  path: string;
  args: string[];
  command: string;
}

export function buildShellInvocation(
  shell: ShellInfo,
  command: string,
  options: ShellInvocationOptions = {},
): ShellInvocation {
  const prepared = options.utf8 === false ? command : utf8ShellCommand(shell, command);
  return { path: shell.path, args: shell.args(prepared), command: prepared };
}

export function utf8ShellCommand(shell: ShellInfo, command: string): string {
  if (shell.kind === 'cmd') return `chcp 65001 >NUL & ${command}`;
  if (shell.kind === 'pwsh' || shell.kind === 'powershell') {
    return `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding; ${command}`;
  }
  return command;
}

function posixShell(kind: ShellKind, path: string, platform: AnyPlatform): ShellInfo {
  return {
    kind,
    path,
    platform,
    args: (command) => ['-lc', command],
  };
}

function windowsShell(kind: ShellKind, path: string, platform: AnyPlatform): ShellInfo {
  if (kind === 'cmd') {
    return {
      kind,
      path,
      platform,
      args: (command) => ['/d', '/s', '/c', command],
    };
  }
  return {
    kind,
    path,
    platform,
    args: (command) => ['-NoProfile', '-Command', command],
  };
}

function defaultIsFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
