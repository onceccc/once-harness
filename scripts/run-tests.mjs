#!/usr/bin/env node
/** 跨平台收集 workspace 测试文件，交给 node --test 运行。 */

import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const roots = ['packages', 'apps', 'plugins'];
const files = [];

for (const area of roots) {
  const areaPath = join(root, area);
  let entries;
  try {
    entries = readdirSync(areaPath, { withFileTypes: true });
  } catch {
    continue;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const testDir = join(areaPath, entry.name, 'test');
    if (!isDirectory(testDir)) continue;
    walk(testDir, files);
  }
}

files.sort();

if (files.length === 0) {
  console.error('没有找到测试文件（packages/*/test、apps/*/test、plugins/*/test）');
  process.exit(1);
}

console.log(`运行 ${files.length} 个测试文件`);
const result = spawnSync(process.execPath, ['--test', ...files], {
  cwd: root,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (entry.isFile() && /\.test\.(ts|js|mjs)$/.test(entry.name)) out.push(path);
  }
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
