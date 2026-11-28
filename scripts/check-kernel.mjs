#!/usr/bin/env node
/** 静态门禁：内核零 IO / 零第三方依赖 / 体量预算 / 平台分支收敛。 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const problems = [];
const summary = [];

checkKernelImports();
checkKernelDependencies();
checkKernelDependents();
checkLineBudget('packages/kernel/src', 2500, 'kernel');
checkProtocolDependencies();
checkLineBudget('packages/plugin-sdk/src', 400, 'plugin-sdk');
checkLineBudget('packages/platform/src', 500, 'platform');
checkLineBudget('packages/host/src', 2000, 'host');
checkLineBudget('packages/protocol/src', 1800, 'protocol');
checkLineBudget('apps/cli/src', 800, 'cli');
checkPluginBudgets();
checkPlatformBranches();

if (problems.length > 0) {
  console.error('静态门禁失败：');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
for (const line of summary) console.log(line);

function checkKernelImports() {
  const files = listTs(join(root, 'packages/kernel/src'));
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const rel = relative(root, file);
    const importPattern = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g;
    let match;
    while ((match = importPattern.exec(source)) !== null) {
      const specifier = match[1];
      if (specifier.startsWith('node:')) problems.push(`${rel}: 内核禁止导入 ${specifier}`);
      if (specifier.startsWith('@once/')) problems.push(`${rel}: 内核禁止导入 ${specifier}`);
      if (specifier.includes('../..') || specifier.includes('packages/')) {
        problems.push(`${rel}: 内核禁止越界导入 ${specifier}`);
      }
    }
    if (/\bprocess\s*\./.test(source)) problems.push(`${rel}: 内核禁止使用 process`);
    if (/\brequire\s*\(/.test(source)) problems.push(`${rel}: 内核禁止使用 require`);
  }
  summary.push(`kernel imports: ${files.length} 个文件通过检查`);
}

function checkKernelDependencies() {
  const pkg = JSON.parse(readFileSync(join(root, 'packages/kernel/package.json'), 'utf8'));
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    const deps = pkg[field];
    if (deps && Object.keys(deps).length > 0) {
      problems.push(`kernel package.json 禁止 ${field}: ${Object.keys(deps).join(', ')}`);
    }
  }
  summary.push('kernel dependencies: 零运行时依赖');
}

function checkKernelDependents() {
  const allowed = new Set(['@once/kernel', '@once/host', '@once/plugin-sdk']);
  for (const area of ['packages', 'apps', 'plugins']) {
    const areaPath = join(root, area);
    if (!isDirectory(areaPath)) continue;
    for (const entry of readdirSync(areaPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(areaPath, entry.name, 'package.json');
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      const deps = {
        ...(pkg.dependencies ?? {}),
        ...(pkg.peerDependencies ?? {}),
        ...(pkg.optionalDependencies ?? {}),
      };
      if (deps['@once/kernel'] && !allowed.has(pkg.name)) {
        problems.push(`${pkg.name}: 只有 @once/host 与 @once/plugin-sdk 可以依赖 @once/kernel`);
      }
    }
  }
  summary.push('kernel dependents: 仅 host / plugin-sdk');
}

function checkProtocolDependencies() {
  const pkgPath = join(root, 'packages/protocol/package.json');
  if (!existsSync(pkgPath)) return;
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const deps = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.peerDependencies ?? {}),
    ...(pkg.optionalDependencies ?? {}),
  };
  const allowedDeps = new Set(['@once/host', 'ws']);
  for (const dep of Object.keys(deps)) {
    if (!allowedDeps.has(dep)) {
      problems.push(`protocol 只允许依赖 @once/host 与 ws，发现 ${dep}`);
    }
  }
  const allowed = new Set(['@once/cli', '@once/desktop']);
  for (const area of ['packages', 'apps', 'plugins']) {
    const areaPath = join(root, area);
    if (!isDirectory(areaPath)) continue;
    for (const entry of readdirSync(areaPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(areaPath, entry.name, 'package.json');
      if (!existsSync(path)) continue;
      const other = JSON.parse(readFileSync(path, 'utf8'));
      if (other.name === '@once/protocol') continue;
      const otherDeps = {
        ...(other.dependencies ?? {}),
        ...(other.peerDependencies ?? {}),
        ...(other.optionalDependencies ?? {}),
      };
      if (otherDeps['@once/protocol'] && !allowed.has(other.name)) {
        problems.push(`${other.name}: 只有 cli / desktop 可以依赖 @once/protocol`);
      }
    }
  }
  summary.push('protocol dependents: 仅 cli / desktop；依赖仅 host / ws');
}

function checkPluginBudgets() {
  const pluginsDir = join(root, 'plugins');
  if (!isDirectory(pluginsDir)) return;
  for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const srcDir = join(pluginsDir, entry.name, 'src');
    if (isDirectory(srcDir)) checkLineBudget(`plugins/${entry.name}/src`, 800, `plugin-${entry.name}`);
  }
}

function checkLineBudget(relDir, budget, label) {
  const files = listTs(join(root, relDir));
  let count = 0;
  for (const file of files) count += countCodeLines(readFileSync(file, 'utf8'));
  summary.push(`${label} LOC: ${count} / ${budget}（${relative(root, join(root, relDir))}）`);
  if (count > budget) problems.push(`${label} 超出体量预算: ${count} > ${budget}`);
}

function checkPlatformBranches() {
  const areas = ['packages', 'apps', 'plugins'];
  for (const area of areas) {
    const areaPath = join(root, area);
    if (!isDirectory(areaPath)) continue;
    for (const entry of readdirSync(areaPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (area === 'packages' && entry.name === 'platform') continue;
      const srcDir = join(areaPath, entry.name, 'src');
      if (!isDirectory(srcDir)) continue;
      for (const file of listTs(srcDir)) {
        const source = readFileSync(file, 'utf8');
        if (/process\s*\.\s*platform/.test(source)) {
          problems.push(`${relative(root, file)}: process.platform 只能出现在 @once/platform`);
        }
      }
    }
  }
  summary.push('platform branches: 仅 @once/platform 读取 process.platform');
}

function countCodeLines(source) {
  let count = 0;
  let inBlock = false;
  for (const raw of source.split('\n')) {
    let line = raw.trim();
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end === -1) continue;
      line = line.slice(end + 2).trim();
      inBlock = false;
      if (line === '') continue;
    }
    if (line.startsWith('/*')) {
      const end = line.indexOf('*/');
      if (end === -1) {
        inBlock = true;
        continue;
      }
      line = line.slice(end + 2).trim();
      if (line === '') continue;
    }
    if (line === '' || line.startsWith('//')) continue;
    count++;
  }
  return count;
}

function listTs(dir) {
  if (!isDirectory(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTs(path));
    else if (extname(entry.name) === '.ts') out.push(path);
  }
  return out;
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
