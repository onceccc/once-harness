/** ESM 插件解析与 manifest 校验。 */

import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { API_VERSION, type Logger, type Plugin, type PluginManifest } from '@once/kernel';
import { currentPlatform } from '@once/platform';
import { isLocalPluginSpec } from './config.js';
import { PluginInstaller } from './installer.js';
import { satisfiesVersion } from './version.js';

export class PluginLoadError extends Error {
  readonly code = 'plugin_load_failed';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PluginLoadError';
  }
}

export class PluginSkippedError extends Error {
  readonly code = 'plugin_skipped';

  constructor(message: string) {
    super(message);
    this.name = 'PluginSkippedError';
  }
}

export interface LoadPluginModuleOptions {
  cwd: string;
  harnessVersion: string;
  logger?: Logger;
  platform?: string;
  apiVersion?: number;
  importModule?: (url: string) => Promise<unknown>;
  /** 入口 URL 附加 mtime 查询参数，避免 ESM 缓存返回旧代码（reload 用）。 */
  cacheBust?: boolean;
  /** 用户安装目录；裸包说明符优先从这里解析。 */
  installDir?: string;
}

export interface LoadedPluginModule {
  specifier: string;
  plugin: Plugin;
  manifest: PluginManifest;
  packageDir: string;
}

export async function loadPluginModule(
  specifier: string,
  options: LoadPluginModuleOptions,
): Promise<LoadedPluginModule> {
  const importModule =
    options.importModule ?? ((url: string) => import(url) as Promise<unknown>);
  const platform = options.platform ?? currentPlatform();
  const expectedApiVersion = options.apiVersion ?? API_VERSION;

  let resolution: Resolution;
  try {
    resolution = await resolveSpecifier(specifier, options.cwd, options.installDir);
  } catch (err) {
    throw new PluginLoadError(`无法解析插件 ${specifier}: ${errorMessage(err)}`, { cause: err });
  }

  const pkg = await findPackageJson(resolution, specifier);
  const manifest = validateManifest(pkg.json, specifier, {
    expectedApiVersion,
    platform,
    harnessVersion: options.harnessVersion,
  });

  const entryUrl = await entryUrlFor(resolve(pkg.dir, manifest.main), options.cacheBust === true, specifier);
  let module: unknown;
  try {
    module = await importModule(entryUrl);
  } catch (err) {
    throw new PluginLoadError(`加载插件模块失败 ${specifier}: ${errorMessage(err)}`, {
      cause: err,
    });
  }
  const plugin = (module as { default?: unknown }).default;
  if (!isPlugin(plugin)) {
    throw new PluginLoadError(`插件 ${specifier} 的默认导出不是有效 Plugin（需要 id 与 setup）`);
  }

  options.logger?.debug(`已加载插件模块: ${specifier}`, { id: plugin.id, entry: entryUrl });
  return { specifier, plugin, manifest, packageDir: pkg.dir };
}

async function entryUrlFor(path: string, cacheBust: boolean, specifier: string): Promise<string> {
  const url = pathToFileURL(path);
  if (!cacheBust) return url.href;
  try {
    const info = await stat(path);
    url.searchParams.set('v', String(Math.floor(info.mtimeMs)));
  } catch (err) {
    throw new PluginLoadError(`读取插件入口失败 ${specifier}: ${errorMessage(err)}`, { cause: err });
  }
  return url.href;
}

interface Resolution {
  url?: string;
  directory?: string;
}

interface PackageJson {
  dir: string;
  json: Record<string, unknown>;
}

async function resolveSpecifier(
  specifier: string,
  cwd: string,
  installDir: string | undefined,
): Promise<Resolution> {
  if (specifier.startsWith('file:')) {
    const path = fileURLToPath(new URL(specifier));
    if (await isDirectory(path)) return { directory: path };
    return { url: pathToFileURL(path).href };
  }
  if (isLocalPluginSpec(specifier)) {
    const path = resolve(cwd, specifier);
    if (await isDirectory(path)) return { directory: path };
    return { url: pathToFileURL(path).href };
  }
  if (installDir) {
    const installed = await installedDirectory(specifier, installDir);
    if (installed) return { directory: installed };
  }
  const resolver = (import.meta as ImportMeta & { resolve?: (spec: string) => string }).resolve;
  if (!resolver) throw new PluginLoadError('当前 Node 版本不支持 import.meta.resolve');
  return { url: resolver(specifier) };
}

async function installedDirectory(specifier: string, installDir: string): Promise<string | undefined> {
  let name: string;
  try {
    name = PluginInstaller.parsePackageName(specifier);
  } catch {
    return undefined;
  }
  const directory = join(installDir, 'node_modules', name);
  return (await isDirectory(directory)) ? directory : undefined;
}

async function findPackageJson(resolution: Resolution, specifier: string): Promise<PackageJson> {
  if (resolution.directory) {
    try {
      return { dir: resolution.directory, json: await readPackage(resolution.directory, specifier) };
    } catch (err) {
      if (err instanceof MissingPackageJson) {
        throw new PluginLoadError(`插件目录缺少 package.json: ${specifier}`);
      }
      throw err;
    }
  }
  if (!resolution.url) throw new PluginLoadError(`无法确定插件位置: ${specifier}`);
  let dir = dirname(fileURLToPath(new URL(resolution.url)));
  for (let depth = 0; depth < 12; depth++) {
    try {
      const json = await readPackage(dir, specifier);
      return { dir, json };
    } catch (err) {
      if (!(err instanceof MissingPackageJson)) throw err;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new PluginLoadError(`找不到插件 package.json: ${specifier}`);
}

class MissingPackageJson extends Error {}

async function readPackage(dir: string, specifier: string): Promise<Record<string, unknown>> {
  const path = join(dir, 'package.json');
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (isCode(err, 'ENOENT')) throw new MissingPackageJson();
    throw new PluginLoadError(`读取插件 package.json 失败 ${path}: ${errorMessage(err)}`, {
      cause: err,
    });
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed)) throw new Error('不是对象');
    return parsed;
  } catch {
    throw new PluginLoadError(`插件 package.json 不是合法 JSON: ${path}（${specifier}）`);
  }
}

function validateManifest(
  pkg: Record<string, unknown>,
  specifier: string,
  checks: { expectedApiVersion: number; platform: string; harnessVersion: string },
): PluginManifest {
  const raw = pkg.harness;
  if (!isRecord(raw)) {
    throw new PluginLoadError(`插件 ${specifier} 缺少 package.json 的 harness 清单`);
  }
  const apiVersion = raw.apiVersion;
  if (typeof apiVersion !== 'number' || !Number.isInteger(apiVersion)) {
    throw new PluginLoadError(`插件 ${specifier} 的 harness.apiVersion 必须是整数`);
  }
  if (apiVersion !== checks.expectedApiVersion) {
    throw new PluginLoadError(
      `插件 ${specifier} 的 apiVersion=${apiVersion} 与内核 ${checks.expectedApiVersion} 不兼容`,
    );
  }

  const main = raw.main;
  if (typeof main !== 'string' || main.length === 0) {
    throw new PluginLoadError(`插件 ${specifier} 的 harness.main 必须是非空字符串`);
  }

  let platforms: string[] | undefined;
  if (raw.platforms !== undefined) {
    if (!Array.isArray(raw.platforms) || raw.platforms.some((item) => typeof item !== 'string')) {
      throw new PluginLoadError(`插件 ${specifier} 的 harness.platforms 必须是字符串数组`);
    }
    platforms = raw.platforms as string[];
    if (!platforms.includes(checks.platform)) {
      throw new PluginSkippedError(
        `插件 ${specifier} 不支持当前平台 ${checks.platform}（声明: ${platforms.join(', ')}）`,
      );
    }
  }

  let requires: { harness?: string } | undefined;
  if (raw.requires !== undefined) {
    if (!isRecord(raw.requires)) {
      throw new PluginLoadError(`插件 ${specifier} 的 harness.requires 必须是对象`);
    }
    if (raw.requires.harness !== undefined) {
      if (typeof raw.requires.harness !== 'string') {
        throw new PluginLoadError(`插件 ${specifier} 的 harness.requires.harness 必须是字符串`);
      }
      const range = raw.requires.harness;
      if (!satisfiesVersion(checks.harnessVersion, range)) {
        throw new PluginLoadError(
          `插件 ${specifier} 要求 harness ${range}，当前为 ${checks.harnessVersion}`,
        );
      }
      requires = { harness: range };
    }
  }

  return {
    apiVersion,
    main,
    ...(platforms ? { platforms } : {}),
    ...(requires ? { requires } : {}),
  };
}

function isPlugin(value: unknown): value is Plugin {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.setup === 'function'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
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
