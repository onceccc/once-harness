/** 宿主：配置分层、插件解析/装载、store 落盘与恢复、审批与事件桥。 */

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
import { createConsoleLogger } from './logger.js';
import { EventPersister } from './persistence.js';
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
  onEvent?: (event: HarnessEvent) => void;
  newId?: (prefix: string) => string;
  now?: () => number;
  harnessVersion?: string;
}

export class HostError extends Error {
  readonly code: 'store_unavailable' | 'store_init_failed';

  constructor(code: HostError['code'], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'HostError';
    this.code = code;
  }
}

export type HostPluginState = 'active' | 'failed' | 'skipped' | 'unloaded';

export interface PluginState {
  id: string;
  state: HostPluginState;
  lastError?: string;
  source?: string;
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
  flush(): Promise<void>;
  hasStore(): boolean;
  close(): Promise<void>;
}

interface LoadedPlugin {
  plugin: Plugin;
  state: PluginState;
}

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

  const loaded: LoadedPlugin[] = [];
  const states: PluginState[] = [];
  let closed = false;

  const recordFailure = (id: string, source: string, err: unknown): void => {
    const message = errorMessage(err);
    logger.error(`插件装载失败: ${id}`, { error: message, source });
    states.push({ id, state: 'failed', lastError: message, source });
  };

  const loadOne = async (plugin: Plugin, source: string): Promise<void> => {
    const id = typeof plugin.id === 'string' ? plugin.id : '';
    if (!id) {
      states.push({ id: '<unnamed>', state: 'failed', lastError: '插件缺少 id', source });
      return;
    }
    if (states.some((item) => item.id === id)) {
      states.push({ id, state: 'failed', lastError: '插件 id 重复', source });
      return;
    }

    const pluginConfig: Record<string, unknown> = { ...(config.pluginsConfig[id] ?? {}) };
    // 选中的 store 插件默认把 root 指向宿主数据目录，得到 <dataDir>/sessions。
    if (config.store === id && pluginConfig['root'] === undefined) {
      pluginConfig['root'] = config.dataDir;
    }

    let contextCreated = false;
    try {
      const ctx = harness.createPluginContext({
        id,
        dataDir: join(config.dataDir, 'plugins', safeDirName(id)),
        config: pluginConfig,
        logger,
      });
      contextCreated = true;
      await withTimeout(
        Promise.resolve(plugin.setup(ctx)),
        harness.limits.setupTimeoutMs,
        `插件 ${id} setup`,
      );
      harness.commitPlugin(id);
      const state: PluginState = { id, state: 'active', source };
      states.push(state);
      loaded.push({ plugin, state });
    } catch (err) {
      if (contextCreated) {
        try {
          await harness.revokePlugin(id);
        } catch (rollbackError) {
          logger.warn(`插件回滚失败: ${id}`, { error: rollbackError });
        }
      }
      recordFailure(id, source, err);
    }
  };

  const loadSpec = async (spec: string, source: string): Promise<void> => {
    try {
      const module = await loadPluginModule(spec, {
        cwd: config.cwd,
        harnessVersion,
        logger,
      });
      await loadOne(module.plugin, `${source}:${spec}`);
    } catch (err) {
      if (err instanceof PluginSkippedError) {
        logger.warn(err.message);
        states.push({ id: spec, state: 'skipped', lastError: err.message, source });
      } else if (err instanceof PluginLoadError) {
        recordFailure(spec, source, err);
      } else {
        recordFailure(spec, source, err);
      }
    }
  };

  for (const spec of config.plugins) await loadSpec(spec, 'config');
  for (const plugin of options.plugins ?? []) await loadOne(plugin, 'inline');
  for (const spec of options.pluginSpecs ?? []) await loadSpec(spec, 'cli');

  const activeIds = (): string[] =>
    loaded.filter((item) => item.state.state === 'active').map((item) => item.state.id);
  harness.setPluginIds(activeIds());

  const unloadAll = async (): Promise<void> => {
    for (let index = loaded.length - 1; index >= 0; index--) {
      const item = loaded[index];
      if (!item || item.state.state !== 'active') continue;
      try {
        await item.plugin.dispose?.();
      } catch (err) {
        logger.warn(`插件 dispose 失败: ${item.state.id}`, { error: err });
      }
      try {
        await harness.revokePlugin(item.state.id);
      } catch (err) {
        logger.warn(`插件撤销失败: ${item.state.id}`, { error: err });
      }
      item.state.state = 'unloaded';
    }
    harness.setPluginIds([]);
  };

  const registeredStore: SessionStore | undefined = harness.registry.getStore();
  const storeOwner = harness.registry.getStoreOwner();
  let selectedStore: SessionStore | undefined;
  if (registeredStore) {
    if (config.store === undefined) {
      selectedStore = registeredStore;
      logger.info(`自动选择会话存储: ${storeOwner ?? '<unknown>'}`);
    } else if (storeOwner === config.store) {
      selectedStore = registeredStore;
    } else {
      logger.warn(
        `config.store=${config.store} 与注册 store 的插件 ${storeOwner ?? '<unknown>'} 不一致；使用内存会话`,
      );
    }
  } else if (config.store) {
    logger.warn(`配置的 store 插件未注册 store: ${config.store}；使用内存会话，resume 不可用`);
  }

  if (selectedStore) {
    try {
      await selectedStore.init();
    } catch (err) {
      await unloadAll();
      throw new HostError('store_init_failed', `会话存储初始化失败: ${errorMessage(err)}`, {
        cause: err,
      });
    }
  }

  const persister = selectedStore ? new EventPersister(selectedStore, logger) : undefined;
  if (persister) {
    harness.subscribe((event) => {
      if (event.durable) persister.add(event);
    });
  }

  return {
    harness,
    config,
    pluginStates: () => states.map((state) => ({ ...state })),
    activePluginIds: activeIds,
    warnings: () => [...loadedConfig.warnings],

    createSession(input) {
      return harness.createSession({
        cwd: input?.cwd ?? config.cwd,
        model: input?.model ?? config.model,
        ...(input?.id ? { id: input.id } : {}),
      });
    },

    replaySession(events, fallback) {
      return harness.replaySession(events, fallback);
    },

    async resumeSession(sessionId, opts = {}) {
      if (!selectedStore) {
        throw new HostError('store_unavailable', '会话存储不可用（未配置或未启用 store）');
      }
      const events = await selectedStore.load(sessionId);
      return harness.replaySession(events, {
        id: sessionId,
        cwd: opts.cwd ?? config.cwd,
        model: opts.model ?? config.model,
      });
    },

    async listSessions() {
      return selectedStore ? selectedStore.list() : [];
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
      await persister?.close();
      await unloadAll();
    },
  };
}

function safeDirName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, '_');
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  if (ms <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
