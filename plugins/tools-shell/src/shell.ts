/** shell 工具：自动探测 shell、UTF-8、超时/取消时终止进程树。 */

import { spawn, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { realpath, stat } from 'node:fs/promises';
import type { Tool, ToolContext, ToolResult } from '@once/plugin-sdk';
import {
  PathEscapeError,
  buildShellInvocation,
  currentPlatform,
  detectShell,
  killTree,
  resolveWithin,
  utf8Env,
} from '@once/platform';

export interface ShellToolsConfig {
  timeoutMs: number;
  maxTimeoutMs: number;
  maxOutputChars: number;
}

export const DEFAULT_SHELL_CONFIG: ShellToolsConfig = {
  timeoutMs: 120_000,
  maxTimeoutMs: 600_000,
  maxOutputChars: 100_000,
};

interface ShellInput {
  command: string;
  cwd?: string;
  timeout_ms?: number;
}

export function readShellConfig(raw: Readonly<Record<string, unknown>>): ShellToolsConfig {
  return {
    timeoutMs: positive(raw['timeoutMs'], DEFAULT_SHELL_CONFIG.timeoutMs),
    maxTimeoutMs: positive(raw['maxTimeoutMs'], DEFAULT_SHELL_CONFIG.maxTimeoutMs),
    maxOutputChars: positive(raw['maxOutputChars'], DEFAULT_SHELL_CONFIG.maxOutputChars),
  };
}

export function createShellTool(config: ShellToolsConfig): Tool {
  return {
    name: 'shell',
    description: '在自动探测的 shell 中执行命令；输出 UTF-8 捕获，超时会终止整棵进程树',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的命令' },
        cwd: { type: 'string', description: '相对工作目录的子目录' },
        timeout_ms: { type: 'integer', description: '本次超时（毫秒）' },
      },
      required: ['command'],
      additionalProperties: false,
    },
    annotations: { readOnly: false, risk: 'high' },
    async preview(raw, ctx) {
      const input = raw as ShellInput;
      try {
        const cwd = await resolveWorkingDir(ctx.cwd, input.cwd);
        const shell = detectShell();
        return {
          title: `运行: ${firstLine(input.command, 80)}`,
          detail: `${shell.kind} · ${cwd} · 超时 ${timeoutFor(input, config)}ms`,
        };
      } catch (err) {
        return { title: '运行命令', detail: errorMessage(err) };
      }
    },
    async execute(raw, ctx) {
      const input = raw as ShellInput;
      try {
        if (typeof input.command !== 'string' || input.command.trim() === '') {
          throw new Error('command 不能为空');
        }
        if (ctx.signal.aborted) {
          return { content: '[aborted] 命令未执行', isError: true };
        }
        const cwd = await resolveWorkingDir(ctx.cwd, input.cwd);
        const timeoutMs = timeoutFor(input, config);
        const shell = detectShell();
        const invocation = buildShellInvocation(shell, withExitCode(input.command, shell.kind));
        return await runCommand({
          file: invocation.path,
          args: invocation.args,
          cwd,
          timeoutMs,
          maxOutputChars: config.maxOutputChars,
          shellKind: shell.kind,
          signal: ctx.signal,
        });
      } catch (err) {
        return { content: `[shell_failed] ${errorMessage(err)}`, isError: true };
      }
    },
  };
}

interface RunOptions {
  file: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  maxOutputChars: number;
  shellKind: string;
  signal: AbortSignal;
}

function runCommand(options: RunOptions): Promise<ToolResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(options.file, options.args, {
        cwd: options.cwd,
        env: utf8Env({ base: process.env }),
        windowsHide: true,
        detached: currentPlatform() !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({ content: `[shell_failed] 启动 shell 失败: ${errorMessage(err)}`, isError: true });
      return;
    }

    let settled = false;
    let timedOut = false;
    let aborted = false;
    let truncated = false;
    let stdout = '';
    let stderr = '';
    let outputChars = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // StringDecoder 保留跨 chunk 的半个多字节字符，避免 UTF-8 边界出现替换符。
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };

    const appendText = (target: 'stdout' | 'stderr', text: string): void => {
      if (text === '') return;
      // stdout 与 stderr 共享一个上限，避免实际输出达到 2 × maxOutputChars。
      const remaining = options.maxOutputChars - outputChars;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      const piece = text.slice(0, remaining);
      if (piece.length < text.length) truncated = true;
      outputChars += piece.length;
      if (target === 'stdout') stdout += piece;
      else stderr += piece;
    };

    const append = (target: 'stdout' | 'stderr', chunk: Buffer): void => {
      // finish 之后（超时/取消）可能还有残余 data，不能再写已 end 的 decoder。
      if (settled) return;
      appendText(target, decoders[target].write(chunk));
    };

    const flushDecoders = (): void => {
      appendText('stdout', decoders.stdout.end());
      appendText('stderr', decoders.stderr.end());
    };

    const terminate = async (): Promise<void> => {
      if (child.pid) await killTree(child.pid, { signal: 'SIGKILL' }).catch(() => undefined);
    };

    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
    };

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      cleanup();
      flushDecoders();
      resolve(
        formatResult({
          exitCode,
          signal,
          timedOut,
          aborted,
          truncated,
          stdout,
          stderr,
          shellKind: options.shellKind,
          maxOutputChars: options.maxOutputChars,
          timeoutMs: options.timeoutMs,
        }),
      );
    };

    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ content: `[shell_failed] ${errorMessage(err)}`, isError: true });
    };

    const onAbort = (): void => {
      aborted = true;
      void terminate().finally(() => finish(null, null));
    };

    if (options.signal.aborted) {
      onAbort();
      return;
    }
    options.signal.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      timedOut = true;
      void terminate().finally(() => finish(null, null));
    }, options.timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => append('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => append('stderr', chunk));
    child.on('error', fail);
    child.on('close', (code, signal) => finish(code, signal));
  });
}

interface FormatOptions {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
  stdout: string;
  stderr: string;
  shellKind: string;
  maxOutputChars: number;
  timeoutMs: number;
}

function formatResult(options: FormatOptions): ToolResult {
  const lines: string[] = [];
  if (options.timedOut) lines.push(`[shell_timeout] 命令超时（${options.timeoutMs}ms）`);
  else if (options.aborted) lines.push('[aborted] 命令已取消');
  lines.push(
    `exit code: ${options.exitCode === null ? 'null' : String(options.exitCode)}${
      options.signal ? ` (signal ${options.signal})` : ''
    }`,
  );
  lines.push(options.stdout ? `stdout:\n${options.stdout}` : 'stdout: (empty)');
  lines.push(options.stderr ? `stderr:\n${options.stderr}` : 'stderr: (empty)');
  if (options.truncated) {
    lines.push(`[... 输出已截断（stdout+stderr 合计），上限 ${options.maxOutputChars} 字符]`);
  }
  const isError =
    options.timedOut || options.aborted || options.exitCode === null || options.exitCode !== 0;
  return {
    content: lines.join('\n'),
    ...(isError ? { isError: true } : {}),
    data: {
      exitCode: options.exitCode,
      signal: options.signal,
      timedOut: options.timedOut,
      aborted: options.aborted,
      truncated: options.truncated,
      shell: options.shellKind,
    },
  };
}

async function resolveWorkingDir(base: string, input: string | undefined): Promise<string> {
  const target = input ?? '.';
  const lexical = resolveWithin(base, target);
  const [realBase, realTarget] = await Promise.all([realpath(base), realpath(lexical)]);
  try {
    resolveWithin(realBase, realTarget);
  } catch {
    throw new PathEscapeError(`路径逃逸（符号链接）: ${target}`);
  }
  const info = await stat(realTarget);
  if (!info.isDirectory()) throw new Error(`不是目录: ${target}`);
  return lexical;
}

/** PowerShell 需要显式把原生命令/脚本失败映射为进程退出码。 */
function withExitCode(command: string, shellKind: string): string {
  if (shellKind !== 'pwsh' && shellKind !== 'powershell') return command;
  return `${command}
$onceOk = $?
$onceCode = $LASTEXITCODE
if ($null -ne $onceCode -and $onceCode -ne 0) { exit $onceCode }
if (-not $onceOk) { exit 1 }
exit 0`;
}

function timeoutFor(input: ShellInput, config: ShellToolsConfig): number {
  const requested =
    typeof input.timeout_ms === 'number' && Number.isFinite(input.timeout_ms)
      ? Math.floor(input.timeout_ms)
      : config.timeoutMs;
  return Math.min(Math.max(requested, 1), config.maxTimeoutMs);
}

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function firstLine(text: string, max: number): string {
  const line = text.split(/\r?\n/)[0] ?? '';
  return line.length <= max ? line : `${line.slice(0, max)}…`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
