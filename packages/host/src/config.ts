/**
 * 配置分层与信任边界。
 * 优先级：默认值 < 用户配置 ~/.once/config.json < 项目配置 .once/config.json < CLI 覆盖。
 * 项目配置只能收紧：不能引入新插件/本地路径，M1 忽略其 pluginsConfig。
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Limits } from '@once/kernel';

export interface ConfigLayer {
  model?: string;
  cwd?: string;
  dataDir?: string;
  defaultProviderId?: string;
  plugins?: readonly string[];
  store?: string;
  limits?: Partial<Limits>;
  pluginsConfig?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export type HostConfigInput = ConfigLayer;

export interface HostConfig {
  model: string;
  cwd: string;
  dataDir: string;
  defaultProviderId?: string;
  plugins: readonly string[];
  store?: string;
  limits?: Partial<Limits>;
  pluginsConfig: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export interface ConfigFilePaths {
  user?: string;
  project?: string;
}

export interface LoadHostConfigOptions {
  cwd?: string;
  /** 内置默认层（低于用户配置），用于发行版默认插件集。 */
  defaults?: HostConfigInput;
  overrides?: HostConfigInput;
  files?: false | ConfigFilePaths;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
}

export interface LoadedHostConfig {
  config: HostConfig;
  warnings: string[];
  sources: { user?: string; project?: string };
}

export class ConfigError extends Error {
  readonly code = 'config_error';

  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const LIMIT_KEYS = new Set<keyof Limits>([
  'maxSteps',
  'toolTimeoutMs',
  'approvalTimeoutMs',
  'maxToolOutputChars',
  'maxParallelTools',
  'setupTimeoutMs',
  'drainTimeoutMs',
  'disposeTimeoutMs',
]);

export async function loadHostConfig(options: LoadHostConfigOptions = {}): Promise<LoadedHostConfig> {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homedir();
  const cwd = resolve(options.cwd ?? process.cwd());
  const warnings: string[] = [];
  const sources: LoadedHostConfig['sources'] = {};

  const userPath =
    options.files === false ? undefined : (options.files?.user ?? join(homeDir, '.once', 'config.json'));
  const projectPath =
    options.files === false ? undefined : (options.files?.project ?? join(cwd, '.once', 'config.json'));

  const userRaw = await readLayer(userPath, env);
  const projectRaw = await readLayer(projectPath, env);
  if (userRaw) sources.user = userRaw.path;
  if (projectRaw) sources.project = projectRaw.path;

  const user = userRaw?.layer;
  const project = projectRaw?.layer;
  const defaults = options.defaults
    ? validateLayer(interpolate(options.defaults, env, '<defaults>'), '<defaults>')
    : undefined;
  const overrides = options.overrides
    ? validateLayer(interpolate(options.overrides, env, '<overrides>'), '<overrides>')
    : undefined;

  const declaredPlugins = dedupe(user?.plugins ?? defaults?.plugins ?? []);
  const declared = new Set(declaredPlugins);

  let plugins = [...declaredPlugins];
  if (project?.plugins) {
    const kept: string[] = [];
    for (const spec of project.plugins) {
      if (isLocalPluginSpec(spec)) {
        warnings.push(`项目配置忽略本地路径插件: ${spec}`);
        continue;
      }
      if (!declared.has(spec)) {
        warnings.push(`项目配置忽略未声明的插件: ${spec}`);
        continue;
      }
      kept.push(spec);
    }
    // 项目配置只能收紧：给出子集即禁用其余插件。
    plugins = dedupe(kept);
  }
  if (project?.pluginsConfig) {
    warnings.push('项目配置中的 pluginsConfig 在 M1 被忽略（只允许用户级插件配置，待 M2-06 收紧策略）');
  }
  if (project?.dataDir) warnings.push('项目配置忽略 dataDir');
  if (project?.cwd) warnings.push('项目配置忽略 cwd');

  let store = user?.store ?? defaults?.store;
  if (project?.store !== undefined) {
    if (declared.has(project.store)) store = project.store;
    else warnings.push(`项目配置忽略未声明的 store: ${project.store}`);
  }

  let model = project?.model ?? user?.model ?? defaults?.model;
  let defaultProviderId =
    project?.defaultProviderId ?? user?.defaultProviderId ?? defaults?.defaultProviderId;
  let limits = {
    ...(defaults?.limits ?? {}),
    ...(user?.limits ?? {}),
    ...(project?.limits ?? {}),
  };
  let pluginsConfig = mergePluginsConfig(defaults?.pluginsConfig, user?.pluginsConfig);
  let dataDir = user?.dataDir ?? defaults?.dataDir;

  if (overrides) {
    if (overrides.plugins !== undefined) plugins = dedupe(overrides.plugins);
    if (overrides.store !== undefined) store = overrides.store;
    if (overrides.model !== undefined) model = overrides.model;
    if (overrides.defaultProviderId !== undefined) {
      defaultProviderId = overrides.defaultProviderId;
    }
    if (overrides.dataDir !== undefined) dataDir = overrides.dataDir;
    limits = { ...limits, ...(overrides.limits ?? {}) };
    pluginsConfig = mergePluginsConfig(pluginsConfig, overrides.pluginsConfig);
  }

  if (!model) {
    throw new ConfigError('缺少模型配置（model）：请在配置或命令行中指定');
  }

  // 用户级 cwd 是默认工作目录（桌面无选择器时依赖它）；显式 overrides 仍优先。
  const resolvedCwd = resolve(overrides?.cwd ?? user?.cwd ?? options.cwd ?? process.cwd());
  const resolvedDataDir = resolve(dataDir ?? join(homeDir, '.once'));

  return {
    config: {
      model,
      cwd: resolvedCwd,
      dataDir: resolvedDataDir,
      ...(defaultProviderId ? { defaultProviderId } : {}),
      plugins,
      ...(store ? { store } : {}),
      ...(Object.keys(limits).length > 0 ? { limits } : {}),
      pluginsConfig,
    },
    warnings,
    sources,
  };
}

export function isLocalPluginSpec(spec: string): boolean {
  return (
    spec.startsWith('.') ||
    spec.startsWith('/') ||
    spec.startsWith('file:') ||
    spec.startsWith('\\\\') ||
    /^[A-Za-z]:[\\/]/.test(spec)
  );
}

interface ReadLayer {
  path: string;
  layer: ConfigLayer;
}

async function readLayer(
  path: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<ReadLayer | undefined> {
  if (!path) return undefined;
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (isCode(err, 'ENOENT')) return undefined;
    throw new ConfigError(`无法读取配置 ${path}: ${errorMessage(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new ConfigError(`配置不是合法 JSON: ${path}`);
  }
  return { path, layer: validateLayer(interpolate(parsed, env, path), path) };
}

function validateLayer(value: unknown, source: string): ConfigLayer {
  if (!isRecord(value)) throw new ConfigError(`${source} 必须是 JSON 对象`);
  const layer: ConfigLayer = {};

  for (const key of ['model', 'cwd', 'dataDir', 'defaultProviderId', 'store'] as const) {
    const item = value[key];
    if (item === undefined) continue;
    if (typeof item !== 'string' || item.length === 0) {
      throw new ConfigError(`${source} 的 ${key} 必须是非空字符串`);
    }
    layer[key] = item;
  }

  if (value.plugins !== undefined) {
    if (!Array.isArray(value.plugins) || value.plugins.some((item) => typeof item !== 'string')) {
      throw new ConfigError(`${source} 的 plugins 必须是字符串数组`);
    }
    layer.plugins = [...(value.plugins as string[])];
  }

  if (value.limits !== undefined) {
    if (!isRecord(value.limits)) throw new ConfigError(`${source} 的 limits 必须是对象`);
    const limits: Partial<Limits> = {};
    for (const [key, raw] of Object.entries(value.limits)) {
      if (!LIMIT_KEYS.has(key as keyof Limits)) continue;
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        throw new ConfigError(`${source} 的 limits.${key} 必须是有限数字`);
      }
      limits[key as keyof Limits] = raw;
    }
    layer.limits = limits;
  }

  if (value.pluginsConfig !== undefined) {
    if (!isRecord(value.pluginsConfig)) {
      throw new ConfigError(`${source} 的 pluginsConfig 必须是对象`);
    }
    const configs: Record<string, Readonly<Record<string, unknown>>> = {};
    for (const [id, raw] of Object.entries(value.pluginsConfig)) {
      if (!isRecord(raw)) {
        throw new ConfigError(`${source} 的 pluginsConfig.${id} 必须是对象`);
      }
      configs[id] = raw;
    }
    layer.pluginsConfig = configs;
  }

  return layer;
}

function interpolate(value: unknown, env: NodeJS.ProcessEnv, source: string): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
      const resolved = env[name];
      if (resolved === undefined) {
        throw new ConfigError(`${source} 引用了未设置的环境变量: ${name}`);
      }
      return resolved;
    });
  }
  if (Array.isArray(value)) return value.map((item) => interpolate(item, env, source));
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = interpolate(item, env, `${source}.${key}`);
    }
    return result;
  }
  return value;
}

function mergePluginsConfig(
  base: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined,
  extra: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined,
): Record<string, Readonly<Record<string, unknown>>> {
  const merged: Record<string, Readonly<Record<string, unknown>>> = {};
  for (const [id, config] of Object.entries(base ?? {})) merged[id] = { ...config };
  for (const [id, config] of Object.entries(extra ?? {})) {
    merged[id] = { ...(merged[id] ?? {}), ...config };
  }
  return merged;
}

function dedupe(items: readonly string[]): string[] {
  return [...new Set(items)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
