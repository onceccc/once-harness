/** Sidecar 子进程入口：加载插件模块，通过能力 API 与父进程通信。 */

import { pathToFileURL } from 'node:url';
import type {
  ChatRequest,
  Command,
  CommandContext,
  HarnessEvent,
  HookHandler,
  HookName,
  Logger,
  Plugin,
  PluginContext,
  Provider,
  SessionView,
  Tool,
  ToolContext,
  ToolResult,
} from '@once/plugin-sdk';
import {
  createLineReader,
  encodeMessage,
  SIDECAR_PROTOCOL_VERSION,
  type Capability,
  type ChildMessage,
  type HookRunRequest,
  type InitMessage,
  type ProviderDescriptor,
  type ToolDescriptor,
} from './protocol.js';

const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

const logger: Logger = {
  debug: (text) => process.stderr.write(`[sidecar] ${text}\n`),
  info: (text) => process.stderr.write(`[sidecar] ${text}\n`),
  warn: (text) => process.stderr.write(`[sidecar] warn: ${text}\n`),
  error: (text) => process.stderr.write(`[sidecar] error: ${text}\n`),
};

const capabilities = new Set<Capability>();
const tools = new Map<string, Tool>();
const providers = new Map<string, Provider>();
const commands = new Map<string, Command>();
const hooks: Array<{ name: HookName; priority?: number; handler: HookHandler<HookName> }> = [];
const subscribers: Array<(event: HarnessEvent) => void> = [];
const disposers: Array<() => void | Promise<void>> = [];
const streams = new Map<number, AbortController>();
let config: Readonly<Record<string, unknown>> = {};
let dataDir = '';
let ready = false;

function send(message: ChildMessage): void {
  process.stdout.write(encodeMessage(message));
}

function requireCapability(capability: Capability): void {
  if (!capabilities.has(capability)) {
    throw Object.assign(new Error(`capability_denied: 未授予 ${capability} 能力`), {
      code: 'capability_denied',
    });
  }
}

function assertStaging(stage: string): void {
  if (ready) throw new Error(`sidecar 已就绪，不能再 ${stage}`);
}

/** 子进程侧的能力 API：只暴露 PluginContext 的白名单子集，没有 resolveProvider。 */
function createContext(): PluginContext {
  return {
    id: 'sidecar-child',
    dataDir,
    config,
    logger,
    inspect: () => ({
      tools: [...tools.values()].map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      })),
      providers: [...providers.keys()],
      commands: [...commands.keys()],
    }),
    resolveProvider: () => undefined,
    registerTool(tool) {
      requireCapability('tools');
      assertStaging('注册工具');
      if (tools.has(tool.name)) throw new Error(`工具已存在: ${tool.name}`);
      tools.set(tool.name, tool);
    },
    registerProvider(provider) {
      requireCapability('providers');
      assertStaging('注册 Provider');
      if (providers.has(provider.id)) throw new Error(`Provider 已存在: ${provider.id}`);
      providers.set(provider.id, provider);
    },
    registerCommand(command) {
      requireCapability('commands');
      assertStaging('注册命令');
      if (commands.has(command.name)) throw new Error(`命令已存在: ${command.name}`);
      commands.set(command.name, command);
    },
    registerStore() {
      throw new Error('capability_denied: sidecar 插件不能注册 SessionStore');
    },
    on(name, handler, opts) {
      requireCapability('hooks');
      assertStaging('注册钩子');
      hooks.push({
        name,
        handler: handler as HookHandler<HookName>,
        ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
      });
      return () => undefined;
    },
    subscribe(handler) {
      requireCapability('events');
      assertStaging('订阅事件');
      subscribers.push(handler);
      return () => undefined;
    },
    onDispose(fn) {
      disposers.push(fn);
    },
    emit(type, data, opts) {
      requireCapability('events');
      if (!type.startsWith('plugin:')) throw new Error(`插件事件必须以 plugin: 开头: ${type}`);
      send({ t: 'emit', type, data, ...(opts ? { opts } : {}) });
    },
  };
}

async function loadPlugin(spec: string): Promise<Plugin> {
  const target = spec.startsWith('.') || /^[A-Za-z]:[\\/]/.test(spec) || spec.startsWith('/')
    ? pathToFileURL(spec).href
    : spec;
  const module = (await import(target)) as { default?: Plugin; plugin?: Plugin };
  const plugin = module.default ?? module.plugin;
  if (!plugin || typeof plugin.setup !== 'function') {
    throw new Error(`sidecar 模块没有默认导出插件: ${spec}`);
  }
  return plugin;
}

async function initialize(message: InitMessage): Promise<void> {
  if (message.protocolVersion !== SIDECAR_PROTOCOL_VERSION) {
    throw new Error(`sidecar 协议版本不匹配: ${message.protocolVersion}`);
  }
  config = message.config;
  dataDir = message.dataDir;
  for (const capability of message.capabilities) capabilities.add(capability);
  const plugin = await loadPlugin(message.module);
  await plugin.setup(createContext());
  ready = true;
  send({
    t: 'ready',
    manifest: {
      tools: [...tools.values()].map(toolDescriptor),
      providers: [...providers.values()].map(
        (provider): ProviderDescriptor => ({ id: provider.id, models: provider.listModels() }),
      ),
      commands: [...commands.values()].map((command) => ({
        name: command.name,
        description: command.description,
      })),
      hooks: hooks.map((hook) => ({
        name: hook.name,
        ...(hook.priority !== undefined ? { priority: hook.priority } : {}),
      })),
      subscribed: subscribers.length > 0,
    },
  });
}

function toolDescriptor(tool: Tool): ToolDescriptor {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
    hasPreview: typeof tool.preview === 'function',
  };
}

async function dispatchRequest(method: string, params: unknown): Promise<unknown> {
  if (method === 'tool.call') {
    const input = params as { name: string; input: unknown; sessionId: string; callId: string; cwd: string };
    const tool = tools.get(input.name);
    if (!tool) throw new Error(`未知工具: ${input.name}`);
    const context: ToolContext = {
      sessionId: input.sessionId,
      callId: input.callId,
      cwd: input.cwd,
      signal: new AbortController().signal,
      log: logger,
    };
    const result = (await tool.execute(input.input, context)) as ToolResult;
    return result;
  }
  if (method === 'tool.preview') {
    const input = params as { name: string; input: unknown; sessionId: string; callId: string; cwd: string };
    const tool = tools.get(input.name);
    if (!tool?.preview) return { title: input.name };
    return tool.preview(input.input, {
      sessionId: input.sessionId,
      callId: input.callId,
      cwd: input.cwd,
      signal: new AbortController().signal,
      log: logger,
    });
  }
  if (method === 'command.call') {
    const input = params as { name: string; args: string; session: SessionView };
    const command = commands.get(input.name);
    if (!command) throw new Error(`未知命令: ${input.name}`);
    return command.run({
      session: input.session,
      args: input.args,
      log: logger,
    } satisfies CommandContext);
  }
  if (method === 'hook.run') {
    const input = params as HookRunRequest;
    const handler = hooks[input.index];
    if (!handler || handler.name !== input.name) throw new Error(`未知钩子: ${input.name}`);
    return handler.handler(input.payload as never, {
      sessionId: input.sessionId,
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      log: logger,
    });
  }
  throw new Error(`未知 sidecar 方法: ${method}`);
}

async function runProvider(message: { streamId: number; providerId: string; request: unknown }): Promise<void> {
  const provider = providers.get(message.providerId);
  const controller = new AbortController();
  streams.set(message.streamId, controller);
  try {
    if (!provider) throw new Error(`未知 Provider: ${message.providerId}`);
    for await (const event of provider.stream(message.request as ChatRequest, controller.signal)) {
      send({ t: 'provider.event', streamId: message.streamId, event });
    }
    send({ t: 'provider.end', streamId: message.streamId });
  } catch (err) {
    send({
      t: 'provider.error',
      streamId: message.streamId,
      error: { code: 'provider_error', message: messageOf(err) },
    });
  } finally {
    streams.delete(message.streamId);
  }
}

function deliverEvent(event: unknown): void {
  for (const handler of subscribers) {
    try {
      handler(event as HarnessEvent);
    } catch (err) {
      logger.warn(`事件处理器失败: ${messageOf(err)}`);
    }
  }
}

async function shutdown(): Promise<void> {
  for (const dispose of [...disposers].reverse()) {
    try {
      await dispose();
    } catch (err) {
      logger.warn(`dispose 失败: ${messageOf(err)}`);
    }
  }
  process.exit(0);
}

let initialized = false;
const reader = createLineReader(
  MAX_MESSAGE_BYTES,
  (line) => {
    let message: { t?: string } & Record<string, unknown>;
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      logger.error('无法解析父进程消息');
      return;
    }
    if (!initialized) {
      if (message['t'] !== 'init') {
        logger.error('第一条消息必须是 init');
        process.exit(1);
      }
      initialized = true;
      void initialize(message as unknown as InitMessage).catch((err) => {
        send({ t: 'setup-error', error: { code: 'setup_failed', message: messageOf(err) } });
        setTimeout(() => process.exit(1), 10);
      });
      return;
    }
    switch (message['t']) {
      case 'request': {
        const request = message as unknown as { id: number; method: string; params: unknown };
        void dispatchRequest(request.method, request.params)
          .then((result) => send({ t: 'response', id: request.id, result }))
          .catch((err) =>
            send({
              t: 'response',
              id: request.id,
              error: { code: 'request_failed', message: messageOf(err) },
            }),
          );
        break;
      }
      case 'provider.start':
        void runProvider(
          message as unknown as { streamId: number; providerId: string; request: unknown },
        );
        break;
      case 'provider.cancel':
        streams.get((message as unknown as { streamId: number }).streamId)?.abort();
        break;
      case 'event':
        deliverEvent((message as unknown as { event: unknown }).event);
        break;
      case 'shutdown':
        void shutdown();
        break;
      default:
        logger.warn(`忽略未知消息: ${String(message['t'])}`);
    }
  },
  (error) => {
    logger.error(error.message);
    process.exit(1);
  },
);

process.stdin.on('data', (chunk: Buffer) => reader.push(chunk));
process.stdin.on('end', () => {
  if (!ready) process.exit(1);
});

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
