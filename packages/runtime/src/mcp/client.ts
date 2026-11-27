import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

import type { InputSchema, SchemaProperty, Tool, ToolResult } from '@once-harness/core';

export interface McpToolSpec {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface McpClientOptions {
  /** 单次 JSON-RPC 请求超时，默认 30s。 */
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const PROTOCOL_VERSION = '2024-11-05';

/**
 * 最小 MCP（Model Context Protocol）客户端，基于 stdio 传输。
 *
 * 为什么自己实现而非引入 SDK：
 * 内核只需要 tools/list 与 tools/call 两个方法，协议是换行分隔的 JSON-RPC。
 * 引入 SDK 会带来额外依赖与版本耦合，而实现成本约 200 行。
 *
 * 只支持 stdio：SSE/HTTP 传输在多用户托管场景才有意义，
 * 本地 harness 拉起子进程是最常见的形态。
 */
export class McpClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly timeoutMs: number;
  private readonly pending = new Map<number, PendingRequest>();
  private buffer = '';
  private nextId = 1;
  private closed = false;

  private constructor(command: string, args: string[], options: McpClientOptions) {
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(options.env ? { env: options.env } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
    }) as ChildProcessWithoutNullStreams;

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => this.onData(chunk));
    this.child.on('exit', () => this.failAll(new Error('MCP 服务进程已退出')));
    this.child.on('error', (error) => this.failAll(error));
  }

  /** 启动子进程并完成 MCP 握手。 */
  static async connect(command: string, args: string[] = [], options: McpClientOptions = {}): Promise<McpClient> {
    const client = new McpClient(command, args, options);
    await client.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'once-harness', version: '0.1.0' },
    });
    client.notify('notifications/initialized');
    return client;
  }

  async listTools(): Promise<McpToolSpec[]> {
    const result = (await this.request('tools/list', {})) as { tools?: McpToolSpec[] } | undefined;
    return Array.isArray(result?.tools) ? result.tools : [];
  }

  async callTool(name: string, args: unknown): Promise<ToolResult> {
    const result = (await this.request('tools/call', { name, arguments: args ?? {} })) as
      | { content?: Array<{ type?: string; text?: string }>; isError?: boolean }
      | undefined;

    const text = (result?.content ?? [])
      .filter((item) => item.type === 'text' && typeof item.text === 'string')
      .map((item) => item.text ?? '')
      .join('\n');

    return {
      content: text.length > 0 ? text : '（MCP 工具返回了空内容）',
      ...(result?.isError === true ? { isError: true } : {}),
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error('MCP 连接已关闭'));
    try {
      this.child.stdin.end();
      this.child.kill();
    } catch {
      // 进程可能已退出
    }
  }

  // ---------------- 内部实现 ----------------

  private onData(chunk: string): void {
    this.buffer += chunk;

    let boundary = this.buffer.indexOf('\n');
    while (boundary !== -1) {
      const line = this.buffer.slice(0, boundary).trim();
      this.buffer = this.buffer.slice(boundary + 1);
      boundary = this.buffer.indexOf('\n');
      if (line.length === 0) continue;

      try {
        this.handleMessage(JSON.parse(line) as { id?: number; result?: unknown; error?: { code: number; message: string } });
      } catch {
        // 非 JSON 输出（日志等）忽略，不要因此中断连接。
      }
    }
  }

  private handleMessage(message: { id?: number; result?: unknown; error?: { code: number; message: string } }): void {
    if (typeof message.id !== 'number') return; // 服务端通知，忽略
    const pending = this.pending.get(message.id);
    if (!pending) return;

    this.pending.delete(message.id);
    clearTimeout(pending.timer);

    if (message.error) {
      pending.reject(new Error(`MCP 错误 ${message.error.code}: ${message.error.message}`));
      return;
    }
    pending.resolve(message.result);
  }

  private request(method: string, params: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('MCP 连接已关闭'));

    const id = this.nextId;
    this.nextId += 1;

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时：${method}`));
      }, this.timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  private notify(method: string, params?: unknown): void {
    if (this.closed) return;
    const payload = params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params };
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private failAll(error: Error): void {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

const SCHEMA_TYPES = new Set(['string', 'number', 'boolean', 'array', 'object']);

/**
 * 把 MCP 返回的完整 JSON Schema 收敛到内核支持的子集。
 *
 * 风险：`enum`、`oneOf` 等约束会被丢弃，意味着参数校验变宽松。
 * 取舍理由：拒绝未知 schema 会导致大量 MCP 工具无法接入；
 * 放宽校验的代价是模型可能传更离谱的参数，但工具自身仍会报错。
 */
export function toInputSchema(schema: unknown): InputSchema {
  const source = (schema ?? {}) as Record<string, unknown>;
  const rawProperties = (source.properties ?? {}) as Record<string, Record<string, unknown>>;

  const properties: Record<string, SchemaProperty> = {};
  for (const [key, value] of Object.entries(rawProperties)) {
    const declared = typeof value.type === 'string' ? value.type : 'string';
    properties[key] = {
      type: SCHEMA_TYPES.has(declared) ? (declared as SchemaProperty['type']) : 'string',
      ...(typeof value.description === 'string' ? { description: value.description } : {}),
    };
  }

  const required = Array.isArray(source.required)
    ? source.required.filter((item): item is string => typeof item === 'string')
    : [];

  return {
    type: 'object',
    ...(Object.keys(properties).length > 0 ? { properties } : {}),
    ...(required.length > 0 ? { required } : {}),
  };
}

/**
 * 把 MCP 工具包装成内核 Tool。
 *
 * 与内置工具完全同构——注册进同一个 ToolRegistry，走同一条执行器路径，
 * 不需要为外部工具开特例。
 */
export function createMcpTools(client: McpClient, specs: McpToolSpec[]): Tool[] {
  return specs.map((spec) => ({
    spec: {
      name: spec.name,
      description: spec.description ?? `MCP 工具：${spec.name}`,
      inputSchema: toInputSchema(spec.inputSchema),
    },
    // 外部工具的影响范围不可知，一律串行并需要审批。
    concurrency: 'exclusive',
    risk: 'ask',
    summarize: (input) => `MCP ${spec.name} ${JSON.stringify(input ?? {})}`.slice(0, 200),
    execute: (input): Promise<ToolResult> => client.callTool(spec.name, input),
  }));
}
