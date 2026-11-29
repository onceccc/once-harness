/** 父进程侧桥接：spawn 子进程、代理工具/Provider/命令/钩子/事件。 */

import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { killTree } from '@once/platform';
import type {
  ChatRequest,
  HookName,
  Logger,
  PluginContext,
  ProviderEvent,
  Tool,
  ToolResult,
} from '@once/plugin-sdk';
import {
  createLineReader,
  encodeMessage,
  SIDECAR_PROTOCOL_VERSION,
  type Capability,
  type ChildMessage,
  type ParentMessage,
  type SidecarManifest,
} from './protocol.js';

export class SidecarError extends Error {
  readonly code: 'unavailable' | 'timeout' | 'protocol' | 'setup_failed';

  constructor(code: SidecarError['code'], message: string) {
    super(message);
    this.name = 'SidecarError';
    this.code = code;
  }
}

export interface SidecarStartOptions {
  id: string;
  module: string;
  dataDir: string;
  config: Readonly<Record<string, unknown>>;
  capabilities: readonly Capability[];
  env?: NodeJS.ProcessEnv;
  logger: Logger;
  setupTimeoutMs: number;
  maxMessageBytes: number;
}

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

interface StreamState {
  push(event: ProviderEvent): void;
  finish(): void;
  fail(error: Error): void;
}

const ALLOWED_ENV = [
  'PATH',
  'Path',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'SystemRoot',
  'SYSTEMROOT',
  'windir',
  'WINDIR',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'TZ',
];

export class SidecarClient {
  private readonly pending = new Map<number, PendingRequest>();
  private readonly streams = new Map<number, StreamState>();
  private nextId = 1;
  private closed = false;
  readonly manifest: Promise<SidecarManifest>;
  private resolveManifest: ((manifest: SidecarManifest) => void) | undefined;
  private rejectManifest: ((error: Error) => void) | undefined;

  constructor(
    private readonly child: ChildProcess,
    private readonly options: SidecarStartOptions,
    private readonly onEmit: (message: Extract<ChildMessage, { t: 'emit' }>) => void,
  ) {
    this.manifest = new Promise<SidecarManifest>((resolve, reject) => {
      this.resolveManifest = resolve;
      this.rejectManifest = reject;
    });
    const reader = createLineReader(
      options.maxMessageBytes,
      (line) => this.handleLine(line),
      (error) => this.failAll(new SidecarError('protocol', error.message)),
    );
    child.stdout?.on('data', (chunk: Buffer) => reader.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text !== '') options.logger.debug(`[sidecar:${options.id}] ${text}`);
    });
    child.on('exit', (code, signal) => {
      const detail = signal ? `signal ${signal}` : `code ${code ?? 'null'}`;
      this.failAll(new SidecarError('unavailable', `sidecar 已退出（${detail}）`));
    });
    child.on('error', (error) => this.failAll(new SidecarError('unavailable', error.message)));
  }

  send(message: ParentMessage): void {
    if (this.closed) return;
    this.child.stdin?.write(encodeMessage(message));
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new SidecarError('unavailable', 'sidecar 不可用'));
    }
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new SidecarError('timeout', `sidecar 调用超时（${method}）`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ t: 'request', id, method, params });
    });
  }

  streamProvider(providerId: string, request: ChatRequest, signal: AbortSignal): AsyncIterable<ProviderEvent> {
    const streamId = this.nextId++;
    const queue: ProviderEvent[] = [];
    let done = false;
    let failure: Error | undefined;
    let wake: (() => void) | undefined;
    const notify = (): void => {
      const resume = wake;
      wake = undefined;
      resume?.();
    };
    const state: StreamState = {
      push: (event) => {
        queue.push(event);
        notify();
      },
      finish: () => {
        done = true;
        notify();
      },
      fail: (error) => {
        failure = error;
        done = true;
        notify();
      },
    };
    this.streams.set(streamId, state);
    if (this.closed) state.fail(new SidecarError('unavailable', 'sidecar 不可用'));
    else this.send({ t: 'provider.start', streamId, providerId, request });

    const cancel = (): void => {
      if (!done) this.send({ t: 'provider.cancel', streamId });
    };
    const onAbort = (): void => {
      cancel();
      state.finish();
    };
    signal.addEventListener('abort', onAbort, { once: true });

    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort);
      this.streams.delete(streamId);
    };

    return {
      [Symbol.asyncIterator]: () => ({
        async next(): Promise<IteratorResult<ProviderEvent>> {
          for (;;) {
            if (queue.length > 0) {
              return { value: queue.shift() as ProviderEvent, done: false };
            }
            if (failure) {
              const error = failure;
              cleanup();
              throw error;
            }
            if (done) {
              cleanup();
              return { value: undefined, done: true };
            }
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        },
        async return(): Promise<IteratorResult<ProviderEvent>> {
          cancel();
          cleanup();
          return { value: undefined, done: true };
        },
      }),
    };
  }

  async close(timeoutMs: number): Promise<void> {
    if (this.closed) return;
    this.send({ t: 'shutdown' });
    const exited = await waitExit(this.child, timeoutMs);
    if (!exited && this.child.pid !== undefined) {
      await killTree(this.child.pid, { signal: 'SIGKILL' }).catch(() => undefined);
      await waitExit(this.child, 1000);
    }
    this.failAll(new SidecarError('unavailable', 'sidecar 已关闭'));
  }

  private handleLine(line: string): void {
    let message: ChildMessage;
    try {
      message = JSON.parse(line) as ChildMessage;
    } catch {
      this.failAll(new SidecarError('protocol', 'sidecar 返回了非法 JSON'));
      return;
    }
    switch (message.t) {
      case 'ready':
        this.resolveManifest?.(message.manifest);
        return;
      case 'setup-error':
        this.rejectManifest?.(new SidecarError('setup_failed', message.error.message));
        return;
      case 'response': {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(remoteError(message.error));
        else pending.resolve(message.result);
        return;
      }
      case 'provider.event':
        this.streams.get(message.streamId)?.push(message.event);
        return;
      case 'provider.end':
        this.streams.get(message.streamId)?.finish();
        return;
      case 'provider.error':
        this.streams.get(message.streamId)?.fail(remoteError(message.error));
        return;
      case 'emit':
        try {
          this.onEmit(message);
        } catch (err) {
          this.options.logger.warn(`sidecar emit 失败: ${messageOf(err)}`);
        }
        return;
      default:
        return;
    }
  }

  private failAll(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    for (const stream of this.streams.values()) stream.fail(error);
    this.streams.clear();
    this.rejectManifest?.(error);
  }
}

export interface StartedSidecar {
  client: SidecarClient;
  manifest: SidecarManifest;
}

export async function startSidecar(
  options: SidecarStartOptions,
  onEmit: (message: Extract<ChildMessage, { t: 'emit' }>) => void,
): Promise<StartedSidecar> {
  const childEntry = fileURLToPath(new URL('./child.js', import.meta.url));
  const child = spawn(process.execPath, [childEntry], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: childEnv(options.env),
  });
  const client = new SidecarClient(child, options, onEmit);
  const timer = setTimeout(() => {
    if (child.pid !== undefined) void killTree(child.pid, { signal: 'SIGKILL' }).catch(() => undefined);
  }, options.setupTimeoutMs);
  try {
    client.send({
      t: 'init',
      protocolVersion: SIDECAR_PROTOCOL_VERSION,
      id: options.id,
      module: options.module,
      dataDir: options.dataDir,
      config: options.config,
      capabilities: options.capabilities,
    });
    const ready = await withTimeout(
      client.manifest,
      options.setupTimeoutMs,
      `sidecar 启动超时（${options.setupTimeoutMs}ms）`,
    );
    validateManifest(ready, options.capabilities);
    return { client, manifest: ready };
  } catch (err) {
    await client.close(500).catch(() => undefined);
    throw err instanceof SidecarError ? err : new SidecarError('setup_failed', messageOf(err));
  } finally {
    clearTimeout(timer);
  }
}

export function registerProxies(
  ctx: PluginContext,
  client: SidecarClient,
  manifest: SidecarManifest,
  callTimeoutMs: number,
): void {
  for (const descriptor of manifest.tools) {
    const tool: Tool = {
      name: descriptor.name,
      description: descriptor.description,
      inputSchema: descriptor.inputSchema as Tool['inputSchema'],
      ...(descriptor.annotations ? { annotations: descriptor.annotations } : {}),
      async execute(input, toolCtx): Promise<ToolResult> {
        try {
          const result = await client.request(
            'tool.call',
            {
              name: descriptor.name,
              input,
              sessionId: toolCtx.sessionId,
              callId: toolCtx.callId,
              cwd: toolCtx.cwd,
            },
            callTimeoutMs,
          );
          return normalizeToolResult(result);
        } catch (err) {
          return { content: `[sidecar_unavailable] ${messageOf(err)}`, isError: true };
        }
      },
      ...(descriptor.hasPreview
        ? {
            async preview(input: unknown, toolCtx: Parameters<NonNullable<Tool['preview']>>[1]) {
              try {
                const preview = await client.request(
                  'tool.preview',
                  {
                    name: descriptor.name,
                    input,
                    sessionId: toolCtx.sessionId,
                    callId: toolCtx.callId,
                    cwd: toolCtx.cwd,
                  },
                  callTimeoutMs,
                );
                return preview as { title: string; detail?: string; diff?: string };
              } catch {
                return { title: descriptor.name };
              }
            },
          }
        : {}),
    };
    ctx.registerTool(tool);
  }

  for (const descriptor of manifest.providers) {
    ctx.registerProvider({
      id: descriptor.id,
      listModels: () => descriptor.models,
      stream: (request, signal) => client.streamProvider(descriptor.id, request, signal),
    });
  }

  for (const descriptor of manifest.commands) {
    ctx.registerCommand({
      name: descriptor.name,
      description: descriptor.description,
      async run(commandCtx) {
        const result = await client.request(
          'command.call',
          { name: descriptor.name, args: commandCtx.args, session: commandCtx.session },
          callTimeoutMs,
        );
        return normalizeCommandResult(result);
      },
    });
  }

  manifest.hooks.forEach((hook, index) => {
    ctx.on(
      hook.name as HookName,
      async (payload, hookCtx) => {
        const result = await client.request(
          'hook.run',
          {
            name: hook.name,
            index,
            payload,
            sessionId: hookCtx.sessionId,
            ...(hookCtx.turnId !== undefined ? { turnId: hookCtx.turnId } : {}),
          },
          callTimeoutMs,
        );
        return result as never;
      },
      hook.priority !== undefined ? { priority: hook.priority } : undefined,
    );
  });

  if (manifest.subscribed) {
    ctx.subscribe((event) => client.send({ t: 'event', event }));
  }
}

function validateManifest(manifest: SidecarManifest, capabilities: readonly Capability[]): void {
  if (!isRecord(manifest)) throw new SidecarError('protocol', 'sidecar 清单格式非法');
  const allowed = new Set(capabilities);
  const check = (name: string, items: unknown, capability: Capability): unknown[] => {
    if (!Array.isArray(items)) throw new SidecarError('protocol', `清单 ${name} 非法`);
    if (items.length > 0 && !allowed.has(capability)) {
      throw new SidecarError('setup_failed', `sidecar 注册了未授予的能力: ${capability}`);
    }
    return items;
  };
  const tools = check('tools', manifest.tools, 'tools');
  const providers = check('providers', manifest.providers, 'providers');
  const commands = check('commands', manifest.commands, 'commands');
  const hooks = check('hooks', manifest.hooks, 'hooks');
  if (tools.length > 100 || providers.length > 10 || commands.length > 20 || hooks.length > 16) {
    throw new SidecarError('protocol', 'sidecar 贡献数量超出上限');
  }
  if (manifest.subscribed === true && !allowed.has('events')) {
    throw new SidecarError('setup_failed', 'sidecar 订阅了未授予的 events 能力');
  }
}

function normalizeToolResult(value: unknown): ToolResult {
  if (!isRecord(value) || typeof value['content'] !== 'string') {
    throw new SidecarError('protocol', 'sidecar 工具返回值非法');
  }
  return {
    content: value['content'],
    ...(value['isError'] === true ? { isError: true } : {}),
    ...(value['data'] !== undefined ? { data: value['data'] } : {}),
  };
}

function normalizeCommandResult(value: unknown): { content?: string; submit?: string } {
  if (!isRecord(value)) return {};
  return {
    ...(typeof value['content'] === 'string' ? { content: value['content'] } : {}),
    ...(typeof value['submit'] === 'string' ? { submit: value['submit'] } : {}),
  };
}

function childEnv(extra: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ALLOWED_ENV) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function remoteError(error: { code: string; message: string }): SidecarError {
  const code = error.code === 'capability_denied' ? 'setup_failed' : 'unavailable';
  return new SidecarError(code, `${error.code}: ${error.message}`);
}

function waitExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SidecarError('timeout', message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
