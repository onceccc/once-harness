import { spawn } from 'node:child_process';
import type { Tool, ToolResult, ToolContext } from '@once-harness/core';
import { truncate } from '@once-harness/core';
import { buildChildEnv, killTree, wrapForUtf8 } from '@once-harness/platform';

interface BashArgs {
  command: string;
  timeout_ms?: number;
}

const MAX_OUTPUT_CHARS = 20_000;
const HARD_TIMEOUT_MS = 600_000;

export const bashTool: Tool = {
  spec: {
    name: 'bash',
    description:
      '在工作目录中执行 shell 命令。跨平台：macOS/Linux 使用 zsh 或 bash，Windows 使用 PowerShell。返回退出码、标准输出与标准错误。',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的命令' },
        timeout_ms: { type: 'number', description: '超时毫秒数，默认 60000，上限 600000' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  concurrency: 'exclusive',
  risk: 'ask',
  summarize: (input) => `执行命令 ${truncate((input as BashArgs).command, 120, '…')}`,
  execute(input, context): Promise<ToolResult> {
    const args = input as BashArgs;
    const timeoutMs = Math.min(Math.max(args.timeout_ms ?? 60_000, 1000), HARD_TIMEOUT_MS);
    const script = wrapForUtf8(args.command, context.shell.kind);

    return new Promise<ToolResult>((resolve) => {
      const child = spawn(context.shell.executable, context.shell.buildArgs(script), {
        cwd: context.cwd,
        env: buildChildEnv(),
        // POSIX 需要独立进程组，killTree 才能用 `kill(-pid)` 整组清理，
        // 否则 npm test 之类的孙进程会残留并占用端口。
        //
        // Windows 必须为 false：detached 会让子进程获得独立控制台，
        // 实测（GitHub Actions windows-latest）导致 stdout 捕获为空、退出码丢失。
        // Windows 的子孙进程清理由 taskkill /T 负责，不依赖 detached。
        detached: context.shell.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const stdout: string[] = [];
      const stderr: string[] = [];
      let settled = false;

      const settle = (result: ToolResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        context.signal.removeEventListener('abort', onAbort);
        resolve(result);
      };

      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => stdout.push(chunk));
      child.stderr?.on('data', (chunk: string) => stderr.push(chunk));

      const onAbort = (): void => {
        if (child.pid !== undefined) killTree(child.pid, { force: true });
        settle({ content: '命令已被中断', isError: true });
      };
      context.signal.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        if (child.pid !== undefined) killTree(child.pid, { force: true });
        settle({ content: `命令执行超时（${timeoutMs}ms），已终止进程树`, isError: true });
      }, timeoutMs);

      child.on('error', (error) => {
        settle({ content: `命令启动失败：${error.message}`, isError: true });
      });

      child.on('close', (code) => {
        const out = truncate(stdout.join(''), MAX_OUTPUT_CHARS);
        const err = truncate(stderr.join(''), MAX_OUTPUT_CHARS);
        const sections = [`退出码: ${code ?? 'unknown'}`];
        if (out.trim().length > 0) sections.push(`--- stdout ---\n${out.trimEnd()}`);
        if (err.trim().length > 0) sections.push(`--- stderr ---\n${err.trimEnd()}`);
        // 成功时不写 isError 字段，与其它工具保持一致（避免 false 与 undefined 两种"成功"语义）。
        settle({ content: sections.join('\n'), ...(code !== 0 ? { isError: true } : {}) });
      });
    });
  },
};
