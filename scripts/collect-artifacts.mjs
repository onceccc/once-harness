#!/usr/bin/env node
/** 把发布产物与签名摘要收集到扁平目录，供 upload-artifact / draft release 使用。 */

import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const platform = process.argv[2];
if (platform !== 'mac' && platform !== 'win') {
  console.error('用法: collect-artifacts.mjs <mac|win>');
  process.exit(2);
}

const source = join(root, 'apps/desktop/.stage/out');
const target = join(root, 'release-artifacts');
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });

const entries = await readdir(source).catch(() => []);
const artifacts = entries.filter((name) => name.endsWith('.dmg') || name.endsWith('-setup.exe'));
if (artifacts.length === 0) {
  console.error(`collect-artifacts: ${source} 中没有 dmg/setup.exe`);
  process.exit(1);
}
for (const name of artifacts) {
  await cp(join(source, name), join(target, name));
}

const signature = join(root, `signature-${platform}.txt`);
if (existsSync(signature)) await cp(signature, join(target, `signature-${platform}.txt`));

console.log(`collect-artifacts: ${artifacts.length} 个产物 -> ${target}`);
