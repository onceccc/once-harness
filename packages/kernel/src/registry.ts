/** 能力注册表：owner 标记、暂存/提交/撤销、不可变快照、冲突检测。 */

import type { Command, RegistrySnapshot } from './plugin.js';
import type { ModelInfo, Provider } from './provider.js';
import type { SessionStore } from './store.js';
import type { Tool, ToolSpec } from './tool.js';
import { HarnessError } from './utils.js';

interface Owned<T> {
  readonly owner: string;
  readonly value: T;
}

interface Staged {
  tools: Tool[];
  providers: Provider[];
  commands: Command[];
  stores: SessionStore[];
}

export class RegistryConflictError extends HarnessError {
  constructor(message: string) {
    super('conflict', message);
    this.name = 'RegistryConflictError';
  }
}

export interface ResolvedTool {
  tool: Tool;
  owner: string;
}

export interface ResolvedProvider {
  provider: Provider;
  modelId: string;
  owner: string;
}

export interface ResolvedCommand {
  command: Command;
  owner: string;
}

export interface ProviderModelCatalog {
  provider: string;
  configured: boolean;
  models: ModelInfo[];
}

export class Registry {
  private readonly tools = new Map<string, Owned<Tool>>();
  private readonly providers = new Map<string, Owned<Provider>>();
  private readonly commands = new Map<string, Owned<Command>>();
  private store: Owned<SessionStore> | undefined;
  private readonly staging = new Map<string, Staged>();
  private readonly suspended = new Set<string>();

  beginStaging(owner: string): void {
    if (!this.staging.has(owner)) {
      this.staging.set(owner, { tools: [], providers: [], commands: [], stores: [] });
    }
  }

  stageTool(owner: string, tool: Tool): void {
    const staging = this.requireStaging(owner);
    if (staging.tools.some((item) => item.name === tool.name)) {
      throw new RegistryConflictError(`工具名在插件内重复: ${tool.name}`);
    }
    staging.tools.push(tool);
  }

  stageProvider(owner: string, provider: Provider): void {
    const staging = this.requireStaging(owner);
    if (staging.providers.some((item) => item.id === provider.id)) {
      throw new RegistryConflictError(`Provider id 在插件内重复: ${provider.id}`);
    }
    staging.providers.push(provider);
  }

  stageCommand(owner: string, command: Command): void {
    const staging = this.requireStaging(owner);
    if (staging.commands.some((item) => item.name === command.name)) {
      throw new RegistryConflictError(`命令名在插件内重复: ${command.name}`);
    }
    staging.commands.push(command);
  }

  stageStore(owner: string, store: SessionStore): void {
    this.requireStaging(owner).stores.push(store);
  }

  /** 原子提交：先整体校验冲突，再落盘；失败时不留下半注册状态。 */
  commit(owner: string): void {
    const staged = this.staging.get(owner);
    if (!staged) return;
    this.staging.delete(owner);
    this.assertNoConflicts(owner, staged);
    for (const tool of staged.tools) this.tools.set(tool.name, { owner, value: tool });
    for (const provider of staged.providers) {
      this.providers.set(provider.id, { owner, value: provider });
    }
    for (const command of staged.commands) this.commands.set(command.name, { owner, value: command });
    const store = staged.stores[0];
    if (store) this.store = { owner, value: store };
  }

  rollback(owner: string): void {
    this.staging.delete(owner);
  }

  revoke(owner: string): void {
    this.staging.delete(owner);
    this.suspended.delete(owner);
    removeOwned(this.tools, owner);
    removeOwned(this.providers, owner);
    removeOwned(this.commands, owner);
    if (this.store?.owner === owner) this.store = undefined;
  }

  suspend(owner: string, suspended: boolean): void {
    if (suspended) this.suspended.add(owner);
    else this.suspended.delete(owner);
  }

  isSuspended(owner: string): boolean {
    return this.suspended.has(owner);
  }

  listTools(): ToolSpec[] {
    const result: ToolSpec[] = [];
    for (const { owner, value } of this.tools.values()) {
      if (!this.suspended.has(owner)) result.push(toolSpec(value));
    }
    return result;
  }

  resolveTool(name: string): Tool | undefined {
    return this.resolveToolWithOwner(name)?.tool;
  }

  resolveToolWithOwner(name: string): ResolvedTool | undefined {
    const owned = this.tools.get(name);
    if (!owned || this.suspended.has(owned.owner)) return undefined;
    return { tool: owned.value, owner: owned.owner };
  }

  resolveProvider(model: string, defaultProviderId?: string): ResolvedProvider | undefined {
    const slash = model.indexOf('/');
    if (slash > 0) {
      const providerId = model.slice(0, slash);
      const owned = this.providers.get(providerId);
      if (!owned || this.suspended.has(owned.owner)) return undefined;
      return { provider: owned.value, modelId: model.slice(slash + 1), owner: owned.owner };
    }
    if (defaultProviderId) {
      const owned = this.providers.get(defaultProviderId);
      if (!owned || this.suspended.has(owned.owner)) return undefined;
      return { provider: owned.value, modelId: model, owner: owned.owner };
    }
    const active = [...this.providers.values()].filter((item) => !this.suspended.has(item.owner));
    if (active.length === 1 && active[0]) {
      return { provider: active[0].value, modelId: model, owner: active[0].owner };
    }
    return undefined;
  }

  resolveCommand(name: string): Command | undefined {
    return this.resolveCommandWithOwner(name)?.command;
  }

  resolveCommandWithOwner(name: string): ResolvedCommand | undefined {
    const owned = this.commands.get(name);
    if (!owned || this.suspended.has(owned.owner)) return undefined;
    return { command: owned.value, owner: owned.owner };
  }

  getStore(): SessionStore | undefined {
    return this.store?.value;
  }

  getStoreOwner(): string | undefined {
    return this.store?.owner;
  }

  snapshot(): RegistrySnapshot {
    return {
      tools: this.listTools(),
      providers: [...this.providers.entries()]
        .filter(([, owned]) => !this.suspended.has(owned.owner))
        .map(([id]) => id),
      commands: [...this.commands.entries()]
        .filter(([, owned]) => !this.suspended.has(owned.owner))
        .map(([name]) => name),
    };
  }

  /** 模型目录给客户端选择用；不含凭据，只暴露提供方是否已配置。 */
  listProviderModels(): ProviderModelCatalog[] {
    return [...this.providers.entries()]
      .filter(([, owned]) => !this.suspended.has(owned.owner))
      .map(([id, owned]) => ({
        provider: id,
        configured: owned.value.isConfigured?.() ?? true,
        models: owned.value.listModels().map((model) => ({ ...model })),
      }));
  }

  private requireStaging(owner: string): Staged {
    const staging = this.staging.get(owner);
    if (!staging) throw new HarnessError('staging_closed', `插件 ${owner} 的 setup 阶段已关闭`);
    return staging;
  }

  private assertNoConflicts(owner: string, staged: Staged): void {
    for (const tool of staged.tools) {
      if (this.tools.has(tool.name)) throw new RegistryConflictError(`工具名冲突: ${tool.name}`);
    }
    for (const provider of staged.providers) {
      if (this.providers.has(provider.id)) {
        throw new RegistryConflictError(`Provider id 冲突: ${provider.id}`);
      }
    }
    for (const command of staged.commands) {
      if (this.commands.has(command.name)) {
        throw new RegistryConflictError(`命令名冲突: ${command.name}`);
      }
    }
    if (staged.stores.length > 1) {
      throw new RegistryConflictError(`插件 ${owner} 注册了多个 SessionStore`);
    }
    if (staged.stores.length > 0 && this.store) {
      throw new RegistryConflictError('已有活跃 SessionStore，不能注册第二个');
    }
    if (staged.tools.length > 0 && this.suspended.has(owner)) {
      throw new RegistryConflictError(`插件 ${owner} 处于暂停状态，不能提交注册`);
    }
  }
}

function toolSpec(tool: Tool): ToolSpec {
  const spec: ToolSpec = {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  };
  if (tool.annotations) spec.annotations = tool.annotations;
  return spec;
}

function removeOwned<T>(map: Map<string, Owned<T>>, owner: string): void {
  for (const [key, owned] of map) {
    if (owned.owner === owner) map.delete(key);
  }
}
