#!/usr/bin/env node
/**
 * 把各插件的 README.md 与可配置项汇总为桌面应用可读取的 plugin-docs.json。
 * 没有 README 的插件不进入目录（桌面插件面板据此隐藏该插件）。
 * 产物不进 git；桌面构建前生成，staging 时复制进打包目录。
 */

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pluginsDir = join(root, 'plugins');
const outDir = join(root, 'apps', 'desktop', 'plugin-docs');
const docs = {};
const plugins = {};
const skipped = [];
const TYPES = new Set(['string', 'text', 'number', 'boolean', 'select', 'json']);

for (const entry of await readdir(pluginsDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = join(pluginsDir, entry.name);
  const manifestPath = join(dir, 'package.json');
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (typeof manifest.name !== 'string') continue;
  const readmePath = join(dir, 'README.md');
  if (!existsSync(readmePath)) {
    skipped.push(manifest.name);
    continue;
  }
  docs[manifest.name] = await readFile(readmePath, 'utf8');
  const config = normalizeConfig(manifest.harness?.config);
  if (config.length > 0) plugins[manifest.name] = { config };
}

await mkdir(outDir, { recursive: true });
await writeFile(
  join(outDir, 'plugin-docs.json'),
  `${JSON.stringify({ docs, plugins })}\n`,
);
console.log(
  `plugin-docs: ${Object.keys(docs).length} 个插件 README、` +
    `${Object.keys(plugins).length} 个可配置插件 → apps/desktop/plugin-docs/plugin-docs.json`,
);
if (skipped.length > 0) console.log(`plugin-docs: 跳过没有 README 的插件: ${skipped.join(', ')}`);

/** 只放行渲染层认识的字段；未知/缺字段的配置项直接丢弃，避免坏 manifest 弄坏设置页。 */
function normalizeConfig(value) {
  if (!Array.isArray(value)) return [];
  const fields = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue;
    const key = raw.key;
    const label = raw.label;
    const type = raw.type;
    if (typeof key !== 'string' || typeof label !== 'string' || !TYPES.has(type)) continue;
    const field = { key, label, type };
    if (typeof raw.description === 'string') field.description = raw.description;
    if (typeof raw.placeholder === 'string') field.placeholder = raw.placeholder;
    if (raw.secret === true) field.secret = true;
    if (typeof raw.default === 'string' || typeof raw.default === 'number' || typeof raw.default === 'boolean') {
      field.default = raw.default;
    }
    if (type === 'select' && Array.isArray(raw.options)) {
      field.options = raw.options
        .filter(
          (option) =>
            typeof option === 'object' &&
            option !== null &&
            typeof option.value === 'string' &&
            typeof option.label === 'string',
        )
        .map((option) => ({ value: option.value, label: option.label }));
    }
    fields.push(field);
  }
  return fields;
}
