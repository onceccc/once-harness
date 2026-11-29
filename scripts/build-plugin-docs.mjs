#!/usr/bin/env node
/**
 * 把各插件的 README.md 汇总为桌面应用可读取的 plugin-docs.json。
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

for (const entry of await readdir(pluginsDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = join(pluginsDir, entry.name);
  const manifestPath = join(dir, 'package.json');
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (typeof manifest.name !== 'string') continue;
  const readmePath = join(dir, 'README.md');
  if (!existsSync(readmePath)) {
    throw new Error(`插件 ${manifest.name} 缺少 README.md（先补齐再构建桌面应用）`);
  }
  docs[manifest.name] = await readFile(readmePath, 'utf8');
}

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, 'plugin-docs.json'), `${JSON.stringify(docs)}\n`);
console.log(`plugin-docs: ${Object.keys(docs).length} 个插件 README → apps/desktop/plugin-docs/plugin-docs.json`);
