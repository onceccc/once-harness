/** MCP stdio 传输：换行分隔 JSON-RPC 2.0，请求/响应匹配、超时与进程清理。 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { killTree } from '@once/platform';
import type { Logger } from '@once/plugin-sdk';

export interface StdioRpcOptions {
  command: string;
  args: readonly string[];
  env?: Readonly<Record<string, string>>;
  cwd?: string;
  logger: Logger;
  requestTimeoutMs?: number;
}

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: unknown): void;
  timer?: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
  signal?: AbortSignal;
}

export class McpRpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'McpRpcError';
    this.code = code;
  }
}

export class StdioRpc {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private readonly exitPromise: Promise<void>;
  private buffer = '';
  private nextId = 1;
  private closed = false;

  constructor(private readonly options: StdioRpcOptions) {
    this.child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => this.onData(chunk));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk: string) => {
      options.logger.debug('MCP stderr', { text: chunk.trimEnd() });
    });
    this.exitPromise = new Promise<void>((resolve) => {
      this.child.once('exit', (code, signal) => {
        if (!this.closed) {
          options.logger.warn('MCP 子进程退出', { code, signal });
        }
        this.rejectAll(new Error(`MCP 子进程已退出（code=${String(code)}, signal=${String(signal)}）`));
        resolve();
      });
    });
    this.child.on('error', (err) => {
      options.logger.warn('MCP 子进程启动失败', { error: err.message });
      this.rejectAll(err);
    });
  }

  request<T = unknown>(method: string, params: unknown, options: RequestOptions = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error('MCP 连接已关闭'));
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? this.options.requestTimeoutMs ?? 30_000;
    return new Promise<T>((resolve, reject) => {
      const entry: Pending = {
        resolve: (value) => resolve(value as T),
        reject,
        ...(options.signal ? { signal: options.signal } : {}),
      };
      if (options.signal) {
        entry.onAbort = () => {
          this.settle(id);
          this.notify('notifications/cancelled', { requestId: id, reason: 'aborted' });
          reject(abortError());
        };
        if (options.signal.aborted) {
          entry.onAbort();
          return;
        }
        options.signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.settle(id);
          reject(new Error(`MCP 请求超时（${timeoutMs}ms）: ${method}`));
        }, timeoutMs);
      }
      this.pending.set(id, entry);
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    this.write({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.rejectAll(new Error('MCP 连接已关闭'));
    try {
      this.child.stdin.end();
    } catch {
      // 进程可能已退出。
    }
    const pid = this.child.pid;
    if (pid) {
      await killTree(pid, { signal: 'SIGTERM' }).catch(() => undefined);
    }
    await Promise.race([this.exitPromise, delay(2_000)]);
  }

  private write(message: unknown): void {
    if (this.closed || !this.child.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline < 0) break;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      this.onLine(line);
    }
  }

  private onLine(line: string): void {
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      message = parsed as Record<string, unknown>;
    } catch {
      this.options.logger.warn('MCP 输出不是合法 JSON', { line: line.slice(0, 200) });
      return;
    }

    const id = message['id'];
    const entry = typeof id === 'number' ? this.pending.get(id) : undefined;
    if (entry) {
      this.settle(id as number);
      if ('error' in message && isRecord(message['error'])) {
        const error = message['error'];
        entry.reject(
          new McpRpcError(
            typeof error['code'] === 'number' ? error['code'] : -32603,
            typeof error['message'] === 'string' ? error['message'] : 'MCP 调用失败',
          ),
        );
      } else {
        entry.resolve(message['result']);
      }
      return;
    }

    // 服务端发起的请求：明确拒绝，避免挂起。
    if (typeof message['method'] === 'string' && id !== undefined) {
      this.write({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: 'MCP 客户端不支持服务端请求' },
      });
    }
  }

  private settle(id: number): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    if (entry.onAbort && entry.signal) {
      entry.signal.removeEventListener('abort', entry.onAbort);
    }
  }

  private rejectAll(error: unknown): void {
    for (const [id, entry] of this.pending) {
      this.settle(id);
      entry.reject(error);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
