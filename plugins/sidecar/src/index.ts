/** Sidecar 插件：把配置指定的模块放到子进程运行，按能力 API 注册贡献。 */

import { isAbsolute, join } from 'node:path';
import { definePlugin, type Plugin } from '@once/plugin-sdk';
import { registerProxies, startSidecar } from './bridge.js';
import { ALL_CAPABILITIES, type Capability } from './protocol.js';

export const SIDECAR_PLUGIN_ID = '@once/plugin-sidecar';

export { SidecarError, type SidecarClient } from './bridge.js';
export type {
  Capability,
  CommandDescriptor,
  HookDescriptor,
  ProviderDescriptor,
  SidecarManifest,
  ToolDescriptor,
} from './protocol.js';

export interface SidecarConfig {
  /** 子进程要加载的插件模块：绝对路径或包说明符（相对路径会被拒绝）。 */
  module: string;
  capabilities: Capability[];
  dataDir: string;
  setupTimeoutMs: number;
  callTimeoutMs: number;
  disposeTimeoutMs: number;
  maxMessageBytes: number;
  /** 原样传给子进程插件的 ctx.config。 */
  childConfig: Readonly<Record<string, unknown>>;
  env?: Record<string, string>;
}

export const DEFAULT_SIDECAR_CONFIG: Omit<SidecarConfig, 'module'> = {
  capabilities: [...ALL_CAPABILITIES],
  dataDir: 'sidecar',
  setupTimeoutMs: 5000,
  callTimeoutMs: 60_000,
  disposeTimeoutMs: 2000,
  maxMessageBytes: 10 * 1024 * 1024,
  childConfig: {},
};

export function readSidecarConfig(raw: Readonly<Record<string, unknown>>): SidecarConfig {
  const module = typeof raw['module'] === 'string' ? raw['module'].trim() : '';
  if (module === '') {
    throw new Error('sidecar 缺少 module 配置（绝对路径或包说明符）');
  }
  if (module.startsWith('.')) {
    throw new Error(`sidecar module 不接受相对路径（请用绝对路径）: ${module}`);
  }
  const capabilities = Array.isArray(raw['capabilities'])
    ? raw['capabilities'].filter((item): item is Capability => ALL_CAPABILITIES.includes(item as Capability))
    : [...ALL_CAPABILITIES];
  const env: Record<string, string> = {};
  if (isRecord(raw['env'])) {
    for (const [key, value] of Object.entries(raw['env'])) {
      if (typeof value === 'string') env[key] = value;
    }
  }
  return {
    module,
    capabilities,
    dataDir: stringValue(raw['dataDir'], DEFAULT_SIDECAR_CONFIG.dataDir),
    setupTimeoutMs: positive(raw['setupTimeoutMs'], DEFAULT_SIDECAR_CONFIG.setupTimeoutMs),
    callTimeoutMs: positive(raw['callTimeoutMs'], DEFAULT_SIDECAR_CONFIG.callTimeoutMs),
    disposeTimeoutMs: positive(raw['disposeTimeoutMs'], DEFAULT_SIDECAR_CONFIG.disposeTimeoutMs),
    maxMessageBytes: positive(raw['maxMessageBytes'], DEFAULT_SIDECAR_CONFIG.maxMessageBytes),
    childConfig: isRecord(raw['config']) ? raw['config'] : {},
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };
}

export function createSidecarPlugin(): Plugin {
  return definePlugin({
    id: SIDECAR_PLUGIN_ID,
    async setup(ctx) {
      const config = readSidecarConfig(ctx.config);
      const dataDir = isAbsolute(config.dataDir) ? config.dataDir : join(ctx.dataDir, config.dataDir);
      const started = await startSidecar(
        {
          id: ctx.id,
          module: config.module,
          dataDir,
          config: config.childConfig,
          capabilities: config.capabilities,
          logger: ctx.logger,
          setupTimeoutMs: config.setupTimeoutMs,
          maxMessageBytes: config.maxMessageBytes,
          ...(config.env ? { env: config.env } : {}),
        },
        (message) => ctx.emit(message.type, message.data, message.opts),
      );
      registerProxies(ctx, started.client, started.manifest, config.callTimeoutMs);
      ctx.onDispose(() => started.client.close(config.disposeTimeoutMs));
    },
  });
}

export const sidecarPlugin = createSidecarPlugin();

export default sidecarPlugin;

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
