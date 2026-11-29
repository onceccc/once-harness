/**
 * 桌面端插件设置：读取构建期目录里的配置声明，校验并持久化用户配置。
 * 只允许操作目录中登记过（即有 README 且声明了 harness.config）的插件与字段，
 * 防止渲染层借设置接口写入任意插件配置。
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { UiPluginConfigField } from '@once/ui-sdk';
import { readUserConfig, writeUserConfig } from '../provider-setup.js';

export interface PluginCatalog {
  docs: Record<string, string>;
  plugins: Record<string, { config?: UiPluginConfigField[] }>;
}

export const EMPTY_CATALOG: PluginCatalog = { docs: {}, plugins: {} };

export async function loadPluginCatalog(appPath: string): Promise<PluginCatalog> {
  let raw: unknown;
  try {
    raw = JSON.parse(
      await readFile(join(appPath, 'plugin-docs', 'plugin-docs.json'), 'utf8'),
    ) as unknown;
  } catch {
    return EMPTY_CATALOG;
  }
  if (!isRecord(raw)) return EMPTY_CATALOG;
  const docs = isRecord(raw['docs']) ? stringRecord(raw['docs']) : {};
  const plugins = isRecord(raw['plugins']) ? normalizePlugins(raw['plugins']) : {};
  return { docs, plugins };
}

export function pluginFields(catalog: PluginCatalog, id: string): UiPluginConfigField[] {
  return catalog.plugins[id]?.config ?? [];
}

/** 只回读表单声明过的字段；apiKey 等未声明字段不进入渲染层。 */
export async function readPluginSettings(
  configPath: string,
  catalog: PluginCatalog,
  id: string,
): Promise<Record<string, unknown>> {
  const fields = requireFields(catalog, id);
  const config = await readUserConfig(configPath);
  const existing = pluginConfig(config, id);
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    if (existing[field.key] !== undefined) values[field.key] = existing[field.key];
  }
  return values;
}

/** 合并保存：只覆盖声明过的字段；空字符串表示删除该键，回退到插件默认值。 */
export async function savePluginSettings(
  configPath: string,
  catalog: PluginCatalog,
  id: string,
  rawValues: unknown,
): Promise<Record<string, unknown>> {
  const fields = requireFields(catalog, id);
  if (!isRecord(rawValues)) throw new Error('插件配置必须是对象');
  const known = new Map(fields.map((field) => [field.key, field]));
  for (const key of Object.keys(rawValues)) {
    if (!known.has(key)) throw new Error(`插件 ${id} 没有配置项 ${key}`);
  }

  const config = await readUserConfig(configPath);
  const existingPlugins = config['pluginsConfig'];
  if (existingPlugins !== undefined && !isRecord(existingPlugins)) {
    throw new Error('配置中的 pluginsConfig 必须是对象');
  }
  const pluginsConfig: Record<string, unknown> = {
    ...(isRecord(existingPlugins) ? existingPlugins : {}),
  };
  const pluginConfigValue = pluginsConfig[id];
  if (pluginConfigValue !== undefined && !isRecord(pluginConfigValue)) {
    throw new Error(`配置中的 ${id} 必须是对象`);
  }
  const next: Record<string, unknown> = { ...(isRecord(pluginConfigValue) ? pluginConfigValue : {}) };

  for (const field of fields) {
    if (!(field.key in rawValues)) continue;
    const value = coerce(field, rawValues[field.key]);
    if (value === undefined) delete next[field.key];
    else next[field.key] = value;
  }
  pluginsConfig[id] = next;
  config['pluginsConfig'] = pluginsConfig;
  await writeUserConfig(configPath, config);
  return readPluginSettings(configPath, catalog, id);
}

function requireFields(catalog: PluginCatalog, id: string): UiPluginConfigField[] {
  if (!Object.hasOwn(catalog.docs, id)) {
    throw new Error(`插件目录中没有 ${id}`);
  }
  const fields = pluginFields(catalog, id);
  if (fields.length === 0) throw new Error(`插件 ${id} 没有可配置项`);
  return fields;
}

function pluginConfig(config: Record<string, unknown>, id: string): Record<string, unknown> {
  const all = config['pluginsConfig'];
  if (!isRecord(all)) return {};
  const value = all[id];
  return isRecord(value) ? value : {};
}

/** 返回 undefined 表示删除该键。 */
function coerce(field: UiPluginConfigField, value: unknown): unknown {
  if (typeof value === 'string' && value === '') return undefined;
  switch (field.type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw new Error(`${field.label} 必须是布尔值`);
      return value;
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`${field.label} 必须是数字`);
      }
      return value;
    }
    case 'select': {
      const allowed = field.options?.map((option) => option.value) ?? [];
      if (typeof value !== 'string' || !allowed.includes(value)) {
        throw new Error(`${field.label} 只能是 ${allowed.join(' / ')}`);
      }
      return value;
    }
    case 'json':
      if (value === null) return undefined;
      if (typeof value === 'object' || typeof value === 'string') return value;
      throw new Error(`${field.label} 必须是 JSON 值`);
    default:
      if (typeof value !== 'string') throw new Error(`${field.label} 必须是字符串`);
      if (value.length > 8192) throw new Error(`${field.label} 过长`);
      return value;
  }
}

function normalizePlugins(raw: Record<string, unknown>): PluginCatalog['plugins'] {
  const result: PluginCatalog['plugins'] = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (!isRecord(entry)) continue;
    const config = normalizeFields(entry['config']);
    if (config.length > 0) result[id] = { config };
  }
  return result;
}

function normalizeFields(raw: unknown): UiPluginConfigField[] {
  if (!Array.isArray(raw)) return [];
  const types = new Set(['string', 'text', 'number', 'boolean', 'select', 'json']);
  const fields: UiPluginConfigField[] = [];
  for (const value of raw) {
    if (!isRecord(value)) continue;
    const key = value['key'];
    const label = value['label'];
    const type = value['type'];
    if (typeof key !== 'string' || typeof label !== 'string' || typeof type !== 'string') continue;
    if (!types.has(type)) continue;
    const field: UiPluginConfigField = { key, label, type: type as UiPluginConfigField['type'] };
    if (typeof value['description'] === 'string') field.description = value['description'];
    if (typeof value['placeholder'] === 'string') field.placeholder = value['placeholder'];
    if (value['secret'] === true) field.secret = true;
    const fallback = value['default'];
    if (typeof fallback === 'string' || typeof fallback === 'number' || typeof fallback === 'boolean') {
      field.default = fallback;
    }
    if (Array.isArray(value['options'])) {
      field.options = value['options']
        .filter(
          (option): option is { value: string; label: string } =>
            isRecord(option) &&
            typeof option['value'] === 'string' &&
            typeof option['label'] === 'string',
        )
        .map((option) => ({ value: option.value, label: option.label }));
    }
    fields.push(field);
  }
  return fields;
}

function stringRecord(raw: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') result[key] = value;
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
