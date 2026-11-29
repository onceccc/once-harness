/** 系统钥匙串：macOS Keychain（security）与 Windows Credential Manager（PasswordVault）。 */

import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { currentPlatform, type AnyPlatform } from './platform.js';
import { findExecutable } from './shell.js';

export const DEFAULT_KEYCHAIN_SERVICE = 'once-harness';

export type KeychainErrorCode = 'invalid_name' | 'invalid_value' | 'unavailable' | 'failed';

export class KeychainError extends Error {
  readonly code: KeychainErrorCode;

  constructor(code: KeychainErrorCode, message: string) {
    super(message);
    this.name = 'KeychainError';
    this.code = code;
  }
}

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** 测试注入点：执行外部命令并返回退出码与输出。 */
export type CommandRunner = (
  file: string,
  args: readonly string[],
  input?: string,
) => Promise<CommandResult>;

export interface KeychainOptions {
  service?: string;
  platform?: AnyPlatform;
  runner?: CommandRunner;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

const NAME_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export async function keychainGet(
  name: string,
  options: KeychainOptions = {},
): Promise<string | undefined> {
  const ctx = resolveContext(name, options);
  if (ctx.platform === 'darwin') return darwinGet(ctx);
  if (ctx.platform === 'win32') return windowsGet(ctx);
  throw unsupported();
}

export async function keychainSet(
  name: string,
  value: string,
  options: KeychainOptions = {},
): Promise<void> {
  const ctx = resolveContext(name, options);
  if (value.length === 0) throw new KeychainError('invalid_value', '密钥不能为空');
  if (value.length > 8192) throw new KeychainError('invalid_value', '密钥过长（上限 8192 字符）');
  if (/[^\x20-\x7e]/.test(value)) {
    // macOS security 对非 ASCII 数据以十六进制回显，无法与普通值区分；统一限制为可打印 ASCII。
    throw new KeychainError('invalid_value', '密钥只能包含可打印 ASCII 字符（API key / token 通常如此）');
  }
  if (ctx.platform === 'darwin') return darwinSet(ctx, value);
  if (ctx.platform === 'win32') return windowsSet(ctx, value);
  throw unsupported();
}

export async function keychainDelete(
  name: string,
  options: KeychainOptions = {},
): Promise<boolean> {
  const ctx = resolveContext(name, options);
  if (ctx.platform === 'darwin') return darwinDelete(ctx);
  if (ctx.platform === 'win32') return windowsDelete(ctx);
  throw unsupported();
}

interface KeychainContext {
  platform: AnyPlatform;
  service: string;
  name: string;
  runner: CommandRunner;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

function resolveContext(name: string, options: KeychainOptions): KeychainContext {
  const service = options.service ?? DEFAULT_KEYCHAIN_SERVICE;
  if (!NAME_PATTERN.test(name)) {
    throw new KeychainError('invalid_name', '条目名只能包含字母、数字、点、下划线与连字符（1-128）');
  }
  if (!NAME_PATTERN.test(service)) {
    throw new KeychainError('invalid_name', '钥匙串服务名只能包含字母、数字、点、下划线与连字符');
  }
  return {
    platform: options.platform ?? currentPlatform(),
    service,
    name,
    runner: options.runner ?? defaultRunner(options.timeoutMs ?? 10_000),
    env: options.env ?? process.env,
    timeoutMs: options.timeoutMs ?? 10_000,
  };
}

function unsupported(): KeychainError {
  return new KeychainError('unavailable', '当前平台不支持系统钥匙串（仅 macOS 与 Windows）');
}

function defaultRunner(timeoutMs: number): CommandRunner {
  return (file, args, input) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        file,
        [...args],
        { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1 << 20, windowsHide: true },
        (error, stdout, stderr) => {
          if (error && typeof (error as { code?: unknown }).code === 'string') {
            reject(new KeychainError('failed', `无法执行 ${file}: ${String((error as { code?: unknown }).code)}`));
            return;
          }
          const code = error
            ? typeof (error as { code?: unknown }).code === 'number'
              ? (error as { code: number }).code
              : 1
            : 0;
          resolve({ code, stdout: stdout ?? '', stderr: stderr ?? '' });
        },
      );
      child.stdin?.end(input ?? '');
    });
}

/** macOS：security 的交互模式从 stdin 读命令，密钥不出现在进程参数里。 */
async function darwinGet(ctx: KeychainContext): Promise<string | undefined> {
  const result = await ctx.runner('security', [
    'find-generic-password',
    '-s',
    ctx.service,
    '-a',
    ctx.name,
    '-w',
  ]);
  if (result.code === 44) return undefined;
  if (result.code !== 0) {
    throw new KeychainError('failed', `读取钥匙串失败（security 退出码 ${result.code}）`);
  }
  return stripTrailingEol(result.stdout);
}

async function darwinSet(ctx: KeychainContext, value: string): Promise<void> {
  const command = [
    'add-generic-password',
    '-U',
    '-s',
    quoteSecurity(ctx.service),
    '-a',
    quoteSecurity(ctx.name),
    '-w',
    quoteSecurity(value),
  ].join(' ');
  const result = await ctx.runner('security', ['-i'], `${command}\n`);
  // security -i 对命令失败也常返回 0，以回读校验为准。
  if (result.code !== 0) {
    throw new KeychainError('failed', `写入钥匙串失败（security 退出码 ${result.code}）`);
  }
  const stored = await darwinGet(ctx);
  if (stored !== value) {
    throw new KeychainError('failed', `写入钥匙串后校验失败: ${ctx.name}`);
  }
}

async function darwinDelete(ctx: KeychainContext): Promise<boolean> {
  const result = await ctx.runner('security', [
    'delete-generic-password',
    '-s',
    ctx.service,
    '-a',
    ctx.name,
  ]);
  if (result.code === 0) return true;
  if (result.code === 44) return false;
  throw new KeychainError('failed', `删除钥匙串条目失败（security 退出码 ${result.code}）`);
}

function quoteSecurity(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function stripTrailingEol(value: string): string {
  if (value.endsWith('\r\n')) return value.slice(0, -2);
  if (value.endsWith('\n')) return value.slice(0, -1);
  return value;
}

/**
 * Windows：powershell.exe 通过 stdin 接收脚本（密钥以 base64 嵌入，不出现在参数里），
 * 再用 WinRT PasswordVault 读写 Credential Manager。
 */
// powershell -Command - 以交互方式读 stdin：每行必须是完整语句，多行块需要空行结束，
// 因此这里只用单行语句，并用 CRLF 结尾。
const PS_HEADER = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '[void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime]',
  '$vault = [Windows.Security.Credentials.PasswordVault]::new()',
].join('\r\n');

function psScript(lines: readonly string[]): string {
  return `${[...lines, ''].join('\r\n')}\r\n`;
}

async function windowsGet(ctx: KeychainContext): Promise<string | undefined> {
  const script = psScript([
    PS_HEADER,
    `try { $cred = $vault.Retrieve(${psQuote(ctx.service)}, ${psQuote(ctx.name)}) } catch { exit 3 }`,
    '$cred.RetrievePassword()',
    '[Console]::Out.Write($cred.Password)',
  ]);
  const result = await runPowerShell(ctx, script);
  if (result.code === 3) return undefined;
  if (result.code !== 0) throw windowsFailure('读取', result.code);
  return result.stdout;
}

async function windowsSet(ctx: KeychainContext, value: string): Promise<void> {
  const encoded = Buffer.from(value, 'utf8').toString('base64');
  const script = psScript([
    PS_HEADER,
    `$secret = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String(${psQuote(encoded)}))`,
    `try { $vault.Remove($vault.Retrieve(${psQuote(ctx.service)}, ${psQuote(ctx.name)})) } catch {}`,
    `$cred = [Windows.Security.Credentials.PasswordCredential]::new(${psQuote(ctx.service)}, ${psQuote(ctx.name)}, $secret)`,
    '$vault.Add($cred)',
    "[Console]::Out.Write('ok')",
  ]);
  const result = await runPowerShell(ctx, script);
  if (result.code !== 0) throw windowsFailure('写入', result.code);
  const stored = await windowsGet(ctx);
  if (stored === undefined) throw new KeychainError('failed', `写入钥匙串后回读为空: ${ctx.name}`);
  if (stored !== value) throw new KeychainError('failed', `写入钥匙串后回读不一致: ${ctx.name}`);
}

async function windowsDelete(ctx: KeychainContext): Promise<boolean> {
  const script = psScript([
    PS_HEADER,
    `try { $vault.Remove($vault.Retrieve(${psQuote(ctx.service)}, ${psQuote(ctx.name)})); [Console]::Out.Write('ok') } catch { exit 3 }`,
  ]);
  const result = await runPowerShell(ctx, script);
  if (result.code === 3) return false;
  if (result.code !== 0) throw windowsFailure('删除', result.code);
  return true;
}

async function runPowerShell(ctx: KeychainContext, script: string): Promise<CommandResult> {
  const executable =
    findExecutable('powershell', ctx.env, isFile, 'win32') ??
    findExecutable('pwsh', ctx.env, isFile, 'win32') ??
    'powershell.exe';
  return ctx.runner(
    executable,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
    script,
  );
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function windowsFailure(action: string, code: number): KeychainError {
  return new KeychainError('failed', `${action}钥匙串失败（PowerShell 退出码 ${code}）`);
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
