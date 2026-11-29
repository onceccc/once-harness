/** 插件契约：三类贡献（能力 / 拦截观察 / 宿主服务）与 PluginContext。 */

import type { HarnessEvent } from './events.js';
import type { HookHandler, HookName } from './hooks.js';
import type { SessionView } from './messages.js';
import type { Provider } from './provider.js';
import type { ResolvedProvider } from './registry.js';
import type { SessionStore } from './store.js';
import type { Tool, ToolSpec } from './tool.js';
import type { Logger } from './utils.js';

export interface CommandContext {
  readonly session: SessionView;
  readonly args: string;
  readonly log: Logger;
  /** 插件 drain 的 abort 模式会触发它；命令可据此提前结束。 */
  readonly signal?: AbortSignal;
}

export interface Command {
  name: string;
  description: string;
  run(ctx: CommandContext): Promise<{ content?: string; submit?: string }>;
}

export interface RegistrySnapshot {
  tools: ToolSpec[];
  providers: string[];
  commands: string[];
}

export interface PluginContext {
  readonly id: string;
  readonly dataDir: string;
  readonly config: Readonly<Record<string, unknown>>;
  readonly logger: Logger;

  inspect(): RegistrySnapshot;
  /** 只读解析当前注册的 Provider；用于模型摘要等插件自身能力，不替代主循环。 */
  resolveProvider(model: string): ResolvedProvider | undefined;
  registerTool(tool: Tool): void;
  registerProvider(provider: Provider): void;
  registerCommand(command: Command): void;
  registerStore(store: SessionStore): void;

  on<K extends HookName>(
    name: K,
    handler: HookHandler<K>,
    opts?: { priority?: number },
  ): () => void;

  subscribe(handler: (event: HarnessEvent) => void): () => void;
  onDispose(fn: () => void | Promise<void>): void;
  emit(type: string, data: unknown, opts?: { durable?: boolean; sessionId?: string }): void;
}

export interface Plugin {
  id: string;
  setup(ctx: PluginContext): void | Promise<void>;
  dispose?(): void | Promise<void>;
}

export interface PluginManifest {
  apiVersion: number;
  main: string;
  platforms?: string[];
  requires?: { harness?: string };
}
