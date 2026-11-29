/**
 * 桌面端 Provider 引导：把 API Key 写入系统钥匙串，并把占位符合并进用户配置。
 * 只在 main 进程调用；配置里永远不写明文密钥。
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { keychainSet } from '@once/platform';

export type SetupProvider = 'anthropic' | 'openai' | 'custom';

export interface ProviderSetupInput {
  provider: SetupProvider;
  apiKey: string;
  /** custom（OpenAI 兼容网关）必填。 */
  baseUrl?: string;
  /** custom 的模型 id；也是写入 models 的唯一模型。 */
  model?: string;
}

export interface ProviderSetupOptions {
  homeDir?: string;
  configPath?: string;
  /** 测试注入；默认写系统钥匙串。 */
  keychain?: (name: string, value: string) => Promise<void>;
}

export interface ProviderSetupResult {
  configPath: string;
  model: string;
  keyName: string;
}

interface ProviderSpec {
  pluginId: string;
  keyName: string;
  defaultModel: string;
  /** 兼容网关需要显式 baseUrl 与模型。 */
  custom: boolean;
}

const PROVIDERS: Readonly<Record<SetupProvider, ProviderSpec>> = {
  anthropic: {
    pluginId: '@once/plugin-provider-anthropic',
    keyName: 'ANTHROPIC_API_KEY',
    defaultModel: 'claude-sonnet-5-5',
    custom: false,
  },
  openai: {
    pluginId: '@once/plugin-provider-openai',
    keyName: 'OPENAI_API_KEY',
    defaultModel: 'gpt-4.1',
    custom: false,
  },
  custom: {
    pluginId: '@once/plugin-provider-openai',
    keyName: 'OPENAI_API_KEY',
    defaultModel: 'gpt-4.1',
    custom: true,
  },
};

const KEY_PATTERN = /^[\x20-\x7e]+$/;
const MODEL_PATTERN = /^[A-Za-z0-9._:/-]{1,200}$/;
/** OpenAI 直连的默认模型；不在其中的 openai/* 视为网关遗留模型。 */
const OPENAI_DEFAULT_MODEL_IDS = new Set(['gpt-4.1', 'gpt-4o']);

export function defaultConfigPath(homeDir: string = homedir()): string {
  return join(homeDir, '.once', 'config.json');
}

/** 校验并归一化来自渲染层的数据；非法输入抛出带中文说明的 Error。 */
export function parseProviderSetupInput(value: unknown): ProviderSetupInput {
  if (!isRecord(value)) throw new Error('配置参数必须是对象');
  const provider = value['provider'];
  if (provider !== 'anthropic' && provider !== 'openai' && provider !== 'custom') {
    throw new Error('不支持的 Provider');
  }
  const rawKey = value['apiKey'];
  if (typeof rawKey !== 'string') throw new Error('API Key 必须是字符串');
  const apiKey = rawKey.trim();
  if (apiKey === '' || apiKey.length > 8192) throw new Error('API Key 长度不合法');
  if (!KEY_PATTERN.test(apiKey)) throw new Error('API Key 只能包含可打印 ASCII 字符');

  const spec = PROVIDERS[provider];
  const rawBaseUrl = value['baseUrl'];
  const baseUrl =
    rawBaseUrl === undefined || rawBaseUrl === ''
      ? undefined
      : typeof rawBaseUrl === 'string'
        ? normalizeBaseUrl(rawBaseUrl)
        : (() => {
            throw new Error('Base URL 必须是字符串');
          })();

  const rawModel = value['model'];
  let model = spec.defaultModel;
  if (spec.custom) {
    if (baseUrl === undefined) throw new Error('OpenAI 兼容网关需要 Base URL');
    if (typeof rawModel !== 'string' || rawModel.trim() === '') {
      throw new Error('OpenAI 兼容网关需要模型名称');
    }
    model = rawModel.trim();
    if (!MODEL_PATTERN.test(model)) throw new Error('模型名称包含非法字符');
  } else if (rawModel !== undefined) {
    if (typeof rawModel !== 'string') throw new Error('模型名称必须是字符串');
  }

  return {
    provider,
    apiKey,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(spec.custom ? { model } : {}),
  };
}

export async function configureProvider(
  rawInput: ProviderSetupInput,
  options: ProviderSetupOptions = {},
): Promise<ProviderSetupResult> {
  const input = parseProviderSetupInput(rawInput);
  const spec = PROVIDERS[input.provider];
  const configPath = options.configPath ?? defaultConfigPath(options.homeDir);
  const setKey = options.keychain ?? ((name, value) => keychainSet(name, value).then(() => undefined));

  await setKey(spec.keyName, input.apiKey);

  const raw = await readConfig(configPath);
  const config = isRecord(raw) ? { ...raw } : {};

  const existingPluginsConfig = config['pluginsConfig'];
  if (existingPluginsConfig !== undefined && !isRecord(existingPluginsConfig)) {
    throw new Error('配置中的 pluginsConfig 必须是对象');
  }
  const pluginsConfig: Record<string, unknown> = {
    ...(isRecord(existingPluginsConfig) ? existingPluginsConfig : {}),
  };
  const existingPluginConfig = pluginsConfig[spec.pluginId];
  if (existingPluginConfig !== undefined && !isRecord(existingPluginConfig)) {
    throw new Error(`配置中的 ${spec.pluginId} 必须是对象`);
  }
  const pluginConfig: Record<string, unknown> = {
    ...(isRecord(existingPluginConfig) ? existingPluginConfig : {}),
  };

  pluginConfig['apiKey'] = `\${keychain:${spec.keyName}}`;
  if (spec.custom) {
    pluginConfig['baseUrl'] = input.baseUrl;
    pluginConfig['models'] = [
      {
        id: input.model ?? spec.defaultModel,
        contextWindow: 64_000,
        maxOutputTokens: 8_192,
        supportsTools: true,
      },
    ];
  } else if (input.provider === 'openai') {
    // 切回 OpenAI 直连时清掉兼容网关的遗留字段，避免旧 baseUrl / models 继续生效。
    delete pluginConfig['baseUrl'];
    delete pluginConfig['models'];
  }
  pluginsConfig[spec.pluginId] = pluginConfig;
  config['pluginsConfig'] = pluginsConfig;

  const plugins = config['plugins'];
  if (Array.isArray(plugins)) {
    const declared = plugins.filter((item): item is string => typeof item === 'string');
    if (!declared.includes(spec.pluginId)) config['plugins'] = [...declared, spec.pluginId];
  }

  const prefix = providerPrefix(input.provider);
  const targetId = input.model ?? spec.defaultModel;
  const currentModel = typeof config['model'] === 'string' ? config['model'] : '';
  const slash = currentModel.indexOf('/');
  const currentPrefix = slash > 0 ? currentModel.slice(0, slash) : '';
  const currentId = slash > 0 ? currentModel.slice(slash + 1) : currentModel;
  // 同一 Provider 下尽量保留用户已选模型；换了 Provider 或模型已不属于新配置时切到目标模型。
  const keepCurrent =
    currentPrefix === prefix &&
    (input.provider === 'anthropic' ||
      (input.provider === 'openai' && OPENAI_DEFAULT_MODEL_IDS.has(currentId)) ||
      (input.provider === 'custom' && currentId === targetId));
  if (!keepCurrent) config['model'] = `${prefix}/${targetId}`;

  await writeConfig(configPath, config);
  return {
    configPath,
    model: typeof config['model'] === 'string' ? config['model'] : '',
    keyName: spec.keyName,
  };
}

function providerPrefix(provider: SetupProvider): string {
  return provider === 'anthropic' ? 'anthropic' : 'openai';
}

function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error('Base URL 不是合法地址');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Base URL 只能是 http 或 https');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('Base URL 不能包含凭据');
  }
  const path = trimTrailingSlashes(url.pathname);
  if (url.hostname === 'api.deepseek.com' && path === '/anthropic') {
    throw new Error(
      'DeepSeek 的 /anthropic 是 Anthropic 兼容端点；OpenAI 兼容网关请使用 https://api.deepseek.com',
    );
  }
  return trimTrailingSlashes(value.trim());
}

/** 索引扫描替代 `/\/+$/`，避免 CodeQL 对多斜杠输入报多项式回溯。 */
function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f) end -= 1;
  return value.slice(0, end);
}

/** 供插件设置复用：读取用户配置对象；文件缺失或不是对象时视为空配置。 */
export async function readUserConfig(path: string): Promise<Record<string, unknown>> {
  const raw = await readConfig(path);
  return isRecord(raw) ? { ...raw } : {};
}

export async function writeUserConfig(
  path: string,
  config: Record<string, unknown>,
): Promise<void> {
  await writeConfig(path, config);
}

async function readConfig(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (isCode(err, 'ENOENT')) return {};
    throw new Error(`无法读取配置 ${path}: ${errorMessage(err)}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`配置不是合法 JSON: ${path}`);
  }
}

async function writeConfig(path: string, config: Record<string, unknown>): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const temp = join(dir, `.config-${process.pid}-${Date.now()}.tmp`);
  await writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, path);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCode(error: unknown, code: string): boolean {
  return isRecord(error) && error['code'] === code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
