/** 宿主：配置分层、插件生命周期、store 落盘与恢复、审批与事件桥。 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  createHarness,
  errorMessage,
  type ApprovalHandler,
  type Harness,
  type HarnessEvent,
  type Logger,
  type Plugin,
  type SessionFallback,
  type SessionHandle,
  type SessionStore,
  type SessionSummary,
  type StoredEvent,
} from '@once/kernel';
import {
  loadHostConfig,
  type ConfigFilePaths,
  type HostConfig,
  type HostConfigInput,
} from './config.js';
import { PluginInstaller, type NpmRunner } from './installer.js';
import { createConsoleLogger } from './logger.js';
import { EventPersister } from './persistence.js';
import {
  PluginLifecycle,
  PluginLifecycleError,
  type DrainPluginOptions,
  type PluginState,
} from './plugin-lifecycle.js';
import { PluginSkippedError, PluginLoadError, loadPluginModule } from './plugin-loader.js';

export const HOST_VERSION = '0.0.0';

export interface HostOptions {
  /** CLI / 内嵌调用方的最高优先级覆盖。 */
  config?: HostConfigInput;
  /** 默认读取 ~/.once/config.json 与 <cwd>/.once/config.json；false 关闭。 */
  configFiles?: false | ConfigFilePaths;
  /** 发行版内置默认层（最低优先级）。 */
  defaults?: HostConfigInput;
  cwd?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  /** 对象形式的插件（测试、演示、内嵌发行版）。 */
  plugins?: readonly Plugin[];
  /** 显式 CLI --plugin 路径，受信任并参与 manifest 校验。 */
  pluginSpecs?: readonly string[];
  approve?: ApprovalHandler;
  logger?: Logger;
  /** 用户安装目录；默认 `<dataDir>/plugins`。 */
  installDir?: string;
  /** 测试注入；默认以参数数组调用 npm。 */
  npmRunner?: NpmRunner;
  onEvent?: (event: HarnessEvent) => void;
  newId?: (prefix: string) => string;
  now?: () => number;
  harnessVersion?: string;
}

export class HostError extends Error {
  readonly code:
    | 'store_unavailable'
    | 'store_init_failed'
    | 'plugin_builtin'
    | 'plugin_not_installed'
    | 'install_failed'
    | 'config_invalid';

  constructor(code: HostError['code'], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'HostError';
    this.code = code;
  }
}

export interface ReloadPluginOptions {
  /** 活跃 turn 中强制 reload：先中止受影响 turn，再 abort 在途操作。 */
  force?: boolean;
  /** 覆盖该插件的 drain 超时。 */
  timeoutMs?: number;
}

export interface Host {
  readonly harness: Harness;
  readonly config: HostConfig;
  pluginStates(): PluginState[];
  activePluginIds(): string[];
  warnings(): string[];
  createSession(input?: { cwd?: string; model?: string; id?: string }): Promise<SessionHandle>;
  replaySession(events: readonly StoredEvent[], fallback: SessionFallback): Promise<SessionHandle>;
  resumeSession(
    sessionId: string,
    opts?: { cwd?: string; model?: string },
  ): Promise<SessionHandle>;
  listSessions(): Promise<SessionSummary[]>;
  /** 卸载单个插件；支持 wait/abort 与 store 的 force 特例。 */
  drainPlugin(id: string, options?: DrainPluginOptions): Promise<PluginState>;
  /** 重新启用 unloaded / failed / skipped 插件；已 active 时原样返回。 */
  enablePlugin(id: string): Promise<PluginState>;
  /** disable = drain。 */
  disablePlugin(id: string, options?: DrainPluginOptions): Promise<PluginState>;
  /** reload = drain + 重新 import/setup；默认拒绝活跃 turn。 */
  reloadPlugin(id: string, options?: ReloadPluginOptions): Promise<PluginState>;
  /** 从用户安装目录 npm 安装并装载插件；只接受 npm 包说明符。 */
  installPlugin(spec: string): Promise<{ id: string; version: string; state: PluginState }>;
  /** 卸载并删除用户安装的插件；内置/非安装插件拒绝。 */
  removePlugin(id: string): Promise<void>;
  /** 内置或随发行版分发的插件不可删除。 */
  isBuiltinPlugin(id: string): boolean;
  /** 运行期修改配置；插件配置变化返回 requiresReload。 */
  setConfig(key: string, value: unknown): { requiresReload: string[] };
  liveSessionIds(): string[];
  flush(): Promise<void>;
  hasStore(): boolean;
  close(): Promise<void>;
}

type PluginActivation =
  | { kind: 'inline'; plugin: Plugin; source: string }
  | { kind: 'spec'; spec: string; source: string };

export async function createHost(options: HostOptions): Promise<Host> {
  const logger = options.logger ?? createConsoleLogger();
  const loadedConfig = await loadHostConfig({
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.config ? { overrides: options.config } : {}),
    ...(options.defaults ? { defaults: options.defaults } : {}),
    ...(options.configFiles !== undefined ? { files: options.configFiles } : {}),
    ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    ...(options.env ? { env: options.env } : {}),
  });
  const config = loadedConfig.config;
  for (const warning of loadedConfig.warnings) logger.warn(warning);

  const harnessVersion = options.harnessVersion ?? HOST_VERSION;
  const harness = createHarness({
    harnessVersion,
    newId: options.newId ?? ((prefix) => `${prefix}-${randomUUID()}`),
    ...(options.now ? { now: options.now } : {}),
    ...(config.limits ? { limits: config.limits } : {}),
    ...(config.defaultProviderId ? { defaultProviderId: config.defaultProviderId } : {}),
    ...(options.approve ? { approve: options.approve } : {}),
    logger,
  });

  if (options.onEvent) harness.subscribe(options.onEvent);

  const sessions = new Set<string>();
  const activations = new Map<string, PluginActivation>();
  const installedIds = new Set<string>();
  const installer = new PluginInstaller({
    dataDir: config.dataDir,
    logger,
    ...(options.installDir ? { installDir: options.installDir } : {}),
    ...(options.npmRunner ? { npmRunner: options.npmRunner } : {}),
  });
  const installDir = options.installDir ?? installer.installDir;
  let selectedStore: SessionStore | undefined;
  let persister: EventPersister | undefined;
  let storeSubscription: (() => void) | undefined;
  let closed = false;

  const detachStore = async (): Promise<void> => {
    storeSubscription?.();
    storeSubscription = undefined;
    await persister?.close();
    persister = undefined;
  };

  const lifecycle = new PluginLifecycle({
    harness,
    logger,
    defaults: {
      setupTimeoutMs: harness.limits.setupTimeoutMs,
      drainTimeoutMs: harness.limits.drainTimeoutMs,
      disposeTimeoutMs: harness.limits.disposeTimeoutMs,
    },
    pluginsConfig: config.pluginsConfig,
    isStoreOwner: (id) => harness.registry.getStoreOwner() === id,
    liveSessionCount: () => sessions.size,
    beforeStoreUnload: detachStore,
    afterStoreUnload: () => {
      selectedStore = undefined;
    },
  });

  const pluginOptionsFor = (id: string): { config: Record<string, unknown>; dataDir: string } => {
    const pluginConfig: Record<string, unknown> = { ...(config.pluginsConfig[id] ?? {}) };
    // 选中的 store 插件默认把 root 指向宿主数据目录，得到 <dataDir>/sessions。
    if (config.store === id && pluginConfig['root'] === undefined) {
      pluginConfig['root'] = config.dataDir;
    }
    return {
      config: pluginConfig,
      dataDir: join(config.dataDir, 'plugins', safeDirName(id)),
    };
  };

  const loadOne = async (plugin: Plugin, source: string): Promise<void> => {
    const id = typeof plugin.id === 'string' ? plugin.id : '';
    if (id && !activations.has(id)) {
      activations.set(id, { kind: 'inline', plugin, source });
    }
    await lifecycle.activate(plugin, source, pluginOptionsFor(id));
  };

  const loadSpec = async (spec: string, source: string): Promise<void> => {
    try {
      const module = await loadPluginModule(spec, {
        cwd: config.cwd,
        harnessVersion,
        logger,
        cacheBust: true,
        installDir,
      });
      const label = `${source}:${spec}`;
      const id = module.plugin.id;
      if (!activations.has(id)) {
        activations.set(id, { kind: 'spec', spec, source: label });
      }
      await loadOne(module.plugin, label);
    } catch (err) {
      if (err instanceof PluginSkippedError) {
        logger.warn(err.message);
        lifecycle.markSkipped(spec, err.message, source);
      } else if (err instanceof PluginLoadError) {
        lifecycle.markFailed(spec, err, source);
      } else {
        lifecycle.markFailed(spec, err, source);
      }
    }
  };

  for (const spec of config.plugins) await loadSpec(spec, 'config');
  for (const plugin of options.plugins ?? []) await loadOne(plugin, 'inline');
  for (const spec of options.pluginSpecs ?? []) await loadSpec(spec, 'cli');

  harness.setPluginIds(lifecycle.activeIds());

  async function attachStore(mode: 'startup' | 'refresh'): Promise<void> {
    const registered = harness.registry.getStore();
    const owner = harness.registry.getStoreOwner();
    if (!registered) {
      if (mode === 'startup' && config.store) {
        logger.warn(`配置的 store 插件未注册 store: ${config.store}；使用内存会话，resume 不可用`);
      }
      return;
    }
    if (config.store === undefined) {
      if (mode === 'startup') logger.info(`自动选择会话存储: ${owner ?? '<unknown>'}`);
    } else if (owner !== config.store) {
      if (mode === 'startup') {
        logger.warn(
          `config.store=${config.store} 与注册 store 的插件 ${owner ?? '<unknown>'} 不一致；使用内存会话`,
        );
      }
      return;
    }
    if (selectedStore === registered && persister) return;

    selectedStore = registered;
    try {
      await registered.init();
    } catch (err) {
      selectedStore = undefined;
      if (mode === 'startup') {
        await lifecycle.unloadAll({ mode: 'abort', force: true });
        throw new HostError('store_init_failed', `会话存储初始化失败: ${errorMessage(err)}`, {
          cause: err,
        });
      }
      logger.error(`会话存储重新初始化失败: ${errorMessage(err)}`);
      return;
    }
    persister = new EventPersister(registered, logger);
    storeSubscription = harness.subscribe((event) => {
      if (event.durable) persister?.add(event);
    });
  }

  await attachStore('startup');

  const activateFromActivation = async (id: string): Promise<PluginState> => {
    const activation = activations.get(id);
    if (!activation) {
      throw new PluginLifecycleError(
        'unknown_plugin',
        `插件 ${id} 没有可用的装载来源（可能在首次装载时失败）`,
      );
    }
    if (activation.kind === 'inline') {
      return lifecycle.activate(activation.plugin, activation.source, {
        ...pluginOptionsFor(id),
        reuse: true,
      });
    }
    try {
      const module = await loadPluginModule(activation.spec, {
        cwd: config.cwd,
        harnessVersion,
        logger,
        cacheBust: true,
        installDir,
      });
      if (module.plugin.id !== id) {
        return lifecycle.markFailed(
          id,
          new Error(`插件 id 在 reload 后变化: ${id} -> ${module.plugin.id}`),
          activation.source,
        );
      }
      return await lifecycle.activate(module.plugin, activation.source, {
        ...pluginOptionsFor(id),
        reuse: true,
      });
    } catch (err) {
      if (err instanceof PluginSkippedError) {
        return lifecycle.markSkipped(id, err.message, activation.source);
      }
      return lifecycle.markFailed(id, err, activation.source);
    }
  };

  const enablePlugin = async (id: string): Promise<PluginState> => {
    if (!activations.has(id)) {
      throw new PluginLifecycleError('unknown_plugin', `未知插件: ${id}`);
    }
    const current = lifecycle.get(id);
    if (current?.state === 'active') return current;
    if (current?.state === 'loading' || current?.state === 'draining') {
      throw new PluginLifecycleError('plugin_busy', `插件 ${id} 正在装载或卸载`);
    }
    const state = await activateFromActivation(id);
    if (state.state === 'active') await attachStore('refresh');
    return state;
  };

  const reloadPlugin = async (
    id: string,
    reloadOptions: ReloadPluginOptions = {},
  ): Promise<PluginState> => {
    if (!activations.has(id)) {
      throw new PluginLifecycleError('unknown_plugin', `未知插件: ${id}`);
    }
    const current = lifecycle.get(id);
    if (current?.state === 'loading' || current?.state === 'draining') {
      throw new PluginLifecycleError('plugin_busy', `插件 ${id} 正在装载或卸载`);
    }
    if (current?.state === 'active') {
      const turns = harness.activeTurnIds();
      if (!reloadOptions.force && (turns.length > 0 || harness.operations.count(id) > 0)) {
        throw new PluginLifecycleError(
          'plugin_busy',
          `插件 ${id} 在活跃 turn 中，reload 需要 force`,
        );
      }
      if (reloadOptions.force) {
        for (const turnId of turns) harness.cancelTurn(turnId);
      }
      await lifecycle.drain(id, {
        mode: reloadOptions.force ? 'abort' : 'wait',
        force: reloadOptions.force === true,
        ...(reloadOptions.timeoutMs !== undefined
          ? { timeoutMs: reloadOptions.timeoutMs }
          : {}),
      });
    }
    const state = await activateFromActivation(id);
    if (state.state === 'active') await attachStore('refresh');
    return state;
  };

  const installPlugin = async (
    spec: string,
  ): Promise<{ id: string; version: string; state: PluginState }> => {
    const installed = await installer.install(spec);
    try {
      const module = await loadPluginModule(installed.name, {
        cwd: config.cwd,
        harnessVersion,
        logger,
        cacheBust: true,
        installDir,
      });
      const id = module.plugin.id;
      const current = lifecycle.get(id);
      if (
        current &&
        current.state !== 'unloaded' &&
        current.state !== 'failed' &&
        current.state !== 'skipped'
      ) {
        throw new HostError('install_failed', `插件已存在或正在运行: ${id}`);
      }
      const source = `installed:${installed.name}`;
      activations.set(id, { kind: 'spec', spec: installed.name, source });
      installedIds.add(id);
      const state = await lifecycle.activate(module.plugin, source, {
        ...pluginOptionsFor(id),
        reuse: true,
      });
      if (state.state === 'active') await attachStore('refresh');
      return { id, version: installed.version, state };
    } catch (err) {
      if (err instanceof HostError) {
        await installer.remove(installed.name).catch(() => undefined);
      }
      throw err;
    }
  };

  const removePlugin = async (id: string): Promise<void> => {
    if (!installedIds.has(id)) {
      throw new HostError('plugin_builtin', `内置或非安装插件不能删除: ${id}`);
    }
    const activation = activations.get(id);
    if (!activation || activation.kind !== 'spec') {
      throw new HostError('plugin_not_installed', `插件没有可删除的安装来源: ${id}`);
    }
    const current = lifecycle.get(id);
    if (current && (current.state === 'active' || current.state === 'draining')) {
      await lifecycle.drain(id, { mode: 'abort', force: true });
    }
    await installer.remove(activation.spec);
    activations.delete(id);
    installedIds.delete(id);
    lifecycle.forget(id);
  };

  const setConfig = (key: string, value: unknown): { requiresReload: string[] } => {
    if (key === 'model') {
      if (typeof value !== 'string' || value.length === 0) {
        throw new HostError('config_invalid', 'config.model 必须是非空字符串');
      }
      config.model = value;
      return { requiresReload: [] };
    }
    const prefix = 'pluginsConfig.';
    if (key.startsWith(prefix)) {
      const id = key.slice(prefix.length);
      if (!id || !isRecord(value)) {
        throw new HostError('config_invalid', `config.${key} 必须是非空插件 id 与对象值`);
      }
      config.pluginsConfig = { ...config.pluginsConfig, [id]: value };
      return { requiresReload: [id] };
    }
    throw new HostError('config_invalid', `不支持的配置键: ${key}`);
  };

  const trackSession = (handle: SessionHandle): SessionHandle => {
    sessions.add(handle.id);
    return handle;
  };

  return {
    harness,
    config,
    pluginStates: () => lifecycle.states(),
    activePluginIds: () => lifecycle.activeIds(),
    warnings: () => [...loadedConfig.warnings],

    async createSession(input) {
      return trackSession(
        await harness.createSession({
          cwd: input?.cwd ?? config.cwd,
          model: input?.model ?? config.model,
          ...(input?.id ? { id: input.id } : {}),
        }),
      );
    },

    async replaySession(events, fallback) {
      return trackSession(await harness.replaySession(events, fallback));
    },

    async resumeSession(sessionId, opts = {}) {
      if (!selectedStore) {
        throw new HostError('store_unavailable', '会话存储不可用（未配置或未启用 store）');
      }
      const events = await selectedStore.load(sessionId);
      return trackSession(
        await harness.replaySession(events, {
          id: sessionId,
          cwd: opts.cwd ?? config.cwd,
          model: opts.model ?? config.model,
        }),
      );
    },

    async listSessions() {
      return selectedStore ? selectedStore.list() : [];
    },

    async drainPlugin(id, drainOptions) {
      return lifecycle.drain(id, drainOptions);
    },

    async enablePlugin(id) {
      return enablePlugin(id);
    },

    async disablePlugin(id, drainOptions) {
      return lifecycle.drain(id, drainOptions);
    },

    async reloadPlugin(id, reloadOptions) {
      return reloadPlugin(id, reloadOptions);
    },

    async installPlugin(spec) {
      return installPlugin(spec);
    },

    async removePlugin(id) {
      return removePlugin(id);
    },

    isBuiltinPlugin(id) {
      return !installedIds.has(id);
    },

    setConfig,

    liveSessionIds() {
      return [...sessions];
    },

    async flush() {
      await persister?.flush();
    },

    hasStore() {
      return selectedStore !== undefined;
    },

    async close() {
      if (closed) return;
      closed = true;
      await detachStore();
      await lifecycle.unloadAll({ mode: 'abort', force: true });
      harness.setPluginIds([]);
    },
  };
}

function safeDirName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, '_');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
