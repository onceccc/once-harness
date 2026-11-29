#!/usr/bin/env node
/** 为发布产物生成 SHA256SUMS.txt（dmg / NSIS setup）。 */

import { createHash } from 'node:crypto';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const dir = process.argv[2] ?? 'dist';
const files = (await collect(dir))
  .filter((file) => /\.(dmg|exe)$/i.test(file))
  .sort((a, b) => a.localeCompare(b));

if (files.length === 0) {
  console.error(`checksums: ${dir} 中没有 dmg/exe`);
  process.exit(1);
}

const lines = [];
for (const file of files) {
  const data = await readFile(file);
  lines.push(`${createHash('sha256').update(data).digest('hex')}  ${relative(dir, file)}`);
}
await writeFile(join(dir, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`);
console.log(`checksums: ${lines.length} 个产物 -> ${join(dir, 'SHA256SUMS.txt')}`);

async function collect(root) {
  const out = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) out.push(...(await collect(path)));
    else if ((await stat(path)).isFile()) out.push(path);
  }
  return out;
}
