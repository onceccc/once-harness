/** 宿主：装配内核、装载插件、连接审批与事件。插件生命周期错误相互隔离。 */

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
  type StoredEvent,
} from '@once/kernel';
import { resolveHostConfig, type HostConfigInput } from './config.js';
import { createConsoleLogger } from './logger.js';

export const HOST_VERSION = '0.0.0';

export interface HostOptions {
  config: HostConfigInput;
  plugins: readonly Plugin[];
  approve?: ApprovalHandler;
  logger?: Logger;
  onEvent?: (event: HarnessEvent) => void;
  newId?: (prefix: string) => string;
  now?: () => number;
  harnessVersion?: string;
}

export type HostPluginState = 'active' | 'failed' | 'unloaded';

export interface PluginState {
  id: string;
  state: HostPluginState;
  lastError?: string;
}

export interface Host {
  readonly harness: Harness;
  readonly config: ReturnType<typeof resolveHostConfig>;
  pluginStates(): PluginState[];
  activePluginIds(): string[];
  createSession(input?: { cwd?: string; model?: string; id?: string }): Promise<SessionHandle>;
  replaySession(events: readonly StoredEvent[], fallback: SessionFallback): Promise<SessionHandle>;
  close(): Promise<void>;
}

interface LoadedPlugin {
  plugin: Plugin;
  state: PluginState;
}

export async function createHost(options: HostOptions): Promise<Host> {
  const config = resolveHostConfig(options.config);
  const logger = options.logger ?? createConsoleLogger();
  const harness = createHarness({
    harnessVersion: options.harnessVersion ?? HOST_VERSION,
    newId: options.newId ?? ((prefix) => `${prefix}-${randomUUID()}`),
    ...(options.now ? { now: options.now } : {}),
    ...(config.limits ? { limits: config.limits } : {}),
    ...(config.defaultProviderId ? { defaultProviderId: config.defaultProviderId } : {}),
    ...(options.approve ? { approve: options.approve } : {}),
    logger,
  });

  if (options.onEvent) harness.subscribe(options.onEvent);

  const loaded: LoadedPlugin[] = [];

  for (const plugin of options.plugins) {
    const id = typeof plugin.id === 'string' ? plugin.id : '';
    if (!id) {
      loaded.push({
        plugin,
        state: { id: '<unnamed>', state: 'failed', lastError: '插件缺少 id' },
      });
      continue;
    }
    if (loaded.some((item) => item.state.id === id)) {
      loaded.push({
        plugin,
        state: { id, state: 'failed', lastError: '插件 id 重复' },
      });
      continue;
    }

    let contextCreated = false;
    try {
      const ctx = harness.createPluginContext({
        id,
        dataDir: join(config.dataDir, 'plugins', safeDirName(id)),
        config: config.pluginsConfig[id] ?? {},
        logger,
      });
      contextCreated = true;
      await withTimeout(
        Promise.resolve(plugin.setup(ctx)),
        harness.limits.setupTimeoutMs,
        `插件 ${id} setup`,
      );
      harness.commitPlugin(id);
      loaded.push({ plugin, state: { id, state: 'active' } });
    } catch (err) {
      if (contextCreated) {
        try {
          await harness.revokePlugin(id);
        } catch (rollbackError) {
          logger.warn(`插件回滚失败: ${id}`, { error: rollbackError });
        }
      }
      const message = errorMessage(err);
      logger.error(`插件装载失败: ${id}`, { error: message });
      loaded.push({ plugin, state: { id, state: 'failed', lastError: message } });
    }
  }

  const activeIds = (): string[] =>
    loaded.filter((item) => item.state.state === 'active').map((item) => item.state.id);
  harness.setPluginIds(activeIds());

  let closed = false;
  return {
    harness,
    config,
    pluginStates: () => loaded.map((item) => ({ ...item.state })),
    activePluginIds: activeIds,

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

    async close() {
      if (closed) return;
      closed = true;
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
        item.state = { id: item.state.id, state: 'unloaded' };
      }
      harness.setPluginIds([]);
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
