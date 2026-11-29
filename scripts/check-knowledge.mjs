#!/usr/bin/env node
/**
 * 知识库同步门禁：
 * - 每个 workspace 包/插件都必须在 docs/knowledge 下被提及（模块级覆盖）。
 * - 每个 plugins/* 插件必须有 README（用途/配置/注册能力/权限与风险）。
 * - 进度文件与知识库入口必须存在。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const problems = [];

requireFile('docs/architecture.md');
requireFile('docs/progress.md');
requireFile('docs/knowledge/README.md');

const knowledgeText = readAllKnowledge();
const packageNames = [];

for (const area of ['packages', 'apps', 'plugins']) {
  const areaPath = join(root, area);
  if (!existsSync(areaPath)) continue;
  for (const entry of readdirSync(areaPath, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgPath = join(areaPath, entry.name, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (typeof pkg.name === 'string') packageNames.push(pkg.name);
  }
}

for (const name of packageNames) {
  if (!knowledgeText.includes(name)) {
    problems.push(`docs/knowledge 缺少包说明: ${name}`);
  }
}

const pluginReadmeCount = checkPluginReadmes();

if (problems.length > 0) {
  console.error('知识库同步检查失败：');
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error('同步规则见 docs/knowledge/README.md：harness 变动必须同时更新知识库。');
  process.exit(1);
}

console.log(`knowledge: ${packageNames.length} 个包均有知识库覆盖`);
console.log(`plugins: ${pluginReadmeCount} 个插件 README 通过`);

function checkPluginReadmes() {
  const requiredSections = ['## 用途', '## 配置', '## 注册能力', '## 权限与风险'];
  const pluginsDir = join(root, 'plugins');
  if (!existsSync(pluginsDir)) return 0;
  let checked = 0;
  for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!existsSync(join(pluginsDir, entry.name, 'package.json'))) continue;
    checked += 1;
    const readmePath = join(pluginsDir, entry.name, 'README.md');
    if (!existsSync(readmePath)) {
      problems.push(`plugins/${entry.name}: 缺少 README.md`);
      continue;
    }
    const text = readFileSync(readmePath, 'utf8');
    if (text.trim().length < 200) {
      problems.push(`plugins/${entry.name}/README.md: 内容过短（至少 200 字符）`);
    }
    for (const heading of requiredSections) {
      if (!text.includes(heading)) {
        problems.push(`plugins/${entry.name}/README.md: 缺少章节 ${heading}`);
      }
    }
  }
  return checked;
}

function requireFile(rel) {
  if (!existsSync(join(root, rel))) problems.push(`缺少文件: ${rel}`);
}

function readAllKnowledge() {
  const dir = join(root, 'docs/knowledge');
  if (!existsSync(dir)) return '';
  const out = [];
  walk(dir, out);
  return out.map((file) => readFileSync(file, 'utf8')).join('\n');
}

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (entry.isFile() && statSync(path).isFile() && /\.md$/.test(entry.name)) out.push(path);
  }
}
