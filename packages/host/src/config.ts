/**
 * 配置分层与信任边界。
 * 优先级：默认值 < 用户配置 ~/.once/config.json < 项目配置 .once/config.json < CLI 覆盖。
 * 项目配置只能收紧：不能引入新插件/本地路径，M1 忽略其 pluginsConfig。
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Limits } from '@once/kernel';
import { keychainGet } from '@once/platform';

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

export interface KeychainAccess {
  /** 返回 undefined 表示条目不存在；抛错表示钥匙串不可用。 */
  get(name: string): Promise<string | undefined>;
}

export interface LoadHostConfigOptions {
  cwd?: string;
  /** 内置默认层（低于用户配置），用于发行版默认插件集。 */
  defaults?: HostConfigInput;
  overrides?: HostConfigInput;
  files?: false | ConfigFilePaths;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  /** 测试注入；默认读取系统钥匙串。 */
  keychain?: KeychainAccess;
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
  const interpolateCtx: InterpolateContext = {
    env,
    warnings,
    warned: new Set(),
    cache: new Map(),
    keychain: options.keychain ?? { get: (name) => keychainGet(name) },
  };

  const userPath =
    options.files === false ? undefined : (options.files?.user ?? join(homeDir, '.once', 'config.json'));
  const projectPath =
    options.files === false ? undefined : (options.files?.project ?? join(cwd, '.once', 'config.json'));

  const userRaw = await readLayer(userPath, interpolateCtx);
  const projectRaw = await readLayer(projectPath, interpolateCtx);
  if (userRaw) sources.user = userRaw.path;
  if (projectRaw) sources.project = projectRaw.path;

  const user = userRaw?.layer;
  const project = projectRaw?.layer;
  const defaults = options.defaults
    ? validateLayer(await interpolate(options.defaults, interpolateCtx, '<defaults>'), '<defaults>')
    : undefined;
  const overrides = options.overrides
    ? validateLayer(await interpolate(options.overrides, interpolateCtx, '<overrides>'), '<overrides>')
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
  ctx: InterpolateContext,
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
  return { path, layer: validateLayer(await interpolate(parsed, ctx, path), path) };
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

interface InterpolateContext {
  env: NodeJS.ProcessEnv;
  warnings: string[];
  warned: Set<string>;
  /** 每个条目只查一次钥匙串，避免重复启动子进程。 */
  cache: Map<string, string | undefined>;
  keychain: KeychainAccess;
}

const TEMPLATE_PATTERN = /\$\{(env|keychain):([A-Za-z_][A-Za-z0-9._-]*)\}/g;

async function interpolate(
  value: unknown,
  ctx: InterpolateContext,
  source: string,
): Promise<unknown> {
  if (typeof value === 'string') return interpolateString(value, ctx, source);
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) items.push(await interpolate(item, ctx, source));
    return items;
  }
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = await interpolate(item, ctx, `${source}.${key}`);
    }
    return result;
  }
  return value;
}

async function interpolateString(
  value: string,
  ctx: InterpolateContext,
  source: string,
): Promise<string> {
  let result = '';
  let last = 0;
  for (const match of value.matchAll(TEMPLATE_PATTERN)) {
    const index = match.index ?? 0;
    result += value.slice(last, index);
    const kind = match[1];
    const name = match[2] ?? '';
    result +=
      kind === 'env' ? envValue(name, ctx, source) : await keychainValue(name, ctx, source);
    last = index + match[0].length;
  }
  return result + value.slice(last);
}

function envValue(name: string, ctx: InterpolateContext, source: string): string {
  const resolved = ctx.env[name];
  if (resolved === undefined) {
    throw new ConfigError(`${source} 引用了未设置的环境变量: ${name}`);
  }
  return resolved;
}

/** 钥匙串优先；缺失或不可用时回退同名环境变量，并只告警一次。 */
async function keychainValue(
  name: string,
  ctx: InterpolateContext,
  source: string,
): Promise<string> {
  if (!ctx.cache.has(name)) {
    try {
      ctx.cache.set(name, await ctx.keychain.get(name));
    } catch (err) {
      ctx.cache.set(name, undefined);
      if (!ctx.warned.has(`keychain-error:${name}`)) {
        ctx.warned.add(`keychain-error:${name}`);
        ctx.warnings.push(`钥匙串读取失败（${name}）：${errorMessage(err)}`);
      }
    }
  }
  const value = ctx.cache.get(name);
  if (value !== undefined) return value;

  const fallback = ctx.env[name];
  if (fallback === undefined) {
    throw new ConfigError(
      `${source} 引用了未设置的钥匙串条目: ${name}（环境变量 ${name} 也未设置）`,
    );
  }
  if (!ctx.warned.has(`keychain-env:${name}`)) {
    ctx.warned.add(`keychain-env:${name}`);
    ctx.warnings.push(`钥匙串未提供 ${name}，已回退到环境变量；建议用 once keychain set ${name} 保存`);
  }
  return fallback;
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
