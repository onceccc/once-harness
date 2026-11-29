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
checkLineBudget('packages/kernel/src', 2600, 'kernel');
checkProtocolDependencies();
checkLineBudget('packages/plugin-sdk/src', 400, 'plugin-sdk');
checkLineBudget('packages/ui-sdk/src', 500, 'ui-sdk');
checkLineBudget('packages/platform/src', 650, 'platform');
checkLineBudget('packages/host/src', 2100, 'host');
checkLineBudget('packages/protocol/src', 1800, 'protocol');
checkLineBudget('apps/cli/src', 900, 'cli');
checkLineBudget('apps/desktop/src/client', 3000, 'desktop-client');
checkTopLevelBudget('apps/desktop/src', 1500, 'desktop-main');
checkPluginBudgets();
checkPlatformBranches();
checkDesktopSecurity();
checkUiPluginSecurity();
checkDesktopPackaging();
checkReleasePipeline();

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
  // XL 可选插件按 architecture §2.4 单独列预算；默认仍是 800。
  const budgets = { sidecar: 1200, 'ui-default': 1400 };
  const pluginsDir = join(root, 'plugins');
  if (!isDirectory(pluginsDir)) return;
  for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const srcDir = join(pluginsDir, entry.name, 'src');
    const budget = budgets[entry.name] ?? 800;
    if (isDirectory(srcDir)) checkLineBudget(`plugins/${entry.name}/src`, budget, `plugin-${entry.name}`);
  }
}

function checkLineBudget(relDir, budget, label) {
  const files = listTs(join(root, relDir));
  let count = 0;
  for (const file of files) count += countCodeLines(readFileSync(file, 'utf8'));
  summary.push(`${label} LOC: ${count} / ${budget}（${relative(root, join(root, relDir))}）`);
  if (count > budget) problems.push(`${label} 超出体量预算: ${count} > ${budget}`);
}

/** 只统计目录直属的 .ts 文件（桌面 main / supervisor，不含渲染层客户端）。 */
function checkTopLevelBudget(relDir, budget, label) {
  const dir = join(root, relDir);
  if (!isDirectory(dir)) return;
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && extname(entry.name) === '.ts')
    .map((entry) => join(dir, entry.name));
  let count = 0;
  for (const file of files) count += countCodeLines(readFileSync(file, 'utf8'));
  summary.push(`${label} LOC: ${count} / ${budget}（${relative(root, dir)}，不含子目录）`);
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

/** 桌面渲染层必须无 Node、严格 CSP，窗口必须是沙箱 + 上下文隔离。 */
function checkUiPluginSecurity() {
  const srcDir = join(root, 'plugins/ui-default/src');
  if (!isDirectory(srcDir)) return;
  for (const file of listTs(srcDir)) {
    const source = readFileSync(file, 'utf8');
    const rel = relative(root, file);
    if (/from\s+['"]node:/.test(source)) problems.push(`${rel}: UI 插件禁止导入 node:`);
    if (/from\s+['"]electron['"]/.test(source)) problems.push(`${rel}: UI 插件禁止导入 electron`);
    if (/\bprocess\s*\./.test(source)) problems.push(`${rel}: UI 插件禁止使用 process`);
    if (/\bwindow\s*\.\s*once\b/.test(source)) problems.push(`${rel}: UI 插件禁止直接访问 window.once`);
    if (/\.innerHTML\s*=/.test(source)) problems.push(`${rel}: 禁止 innerHTML（模型输出必须走 textContent）`);
    if (/insertAdjacentHTML/.test(source)) problems.push(`${rel}: 禁止 insertAdjacentHTML`);
    if (/\bnew Function\s*\(/.test(source) || /\beval\s*\(/.test(source)) {
      problems.push(`${rel}: UI 插件禁止动态代码执行`);
    }
  }
  summary.push('ui plugin: 无 Node/Electron/token/innerHTML 访问');
}

function checkDesktopSecurity() {
  const desktop = join(root, 'apps/desktop');
  if (!isDirectory(desktop)) return;

  const security = readFileSync(join(desktop, 'src/security.ts'), 'utf8');
  const required = [
    [/nodeIntegration:\s*false/, 'nodeIntegration: false'],
    [/contextIsolation:\s*true/, 'contextIsolation: true'],
    [/sandbox:\s*true/, 'sandbox: true'],
    [/webviewTag:\s*false/, 'webviewTag: false'],
    [/allowRunningInsecureContent:\s*false/, 'allowRunningInsecureContent: false'],
  ];
  for (const [pattern, label] of required) {
    if (!pattern.test(security)) problems.push(`apps/desktop/src/security.ts: 缺少 ${label}`);
  }

  const html = readFileSync(join(desktop, 'renderer/index.html'), 'utf8');
  if (!/Content-Security-Policy/.test(html)) {
    problems.push('apps/desktop/renderer/index.html: 缺少 CSP');
  }
  if (!/default-src 'none'/.test(html)) {
    problems.push("apps/desktop/renderer/index.html: CSP 必须以 default-src 'none' 开头");
  }
  if (!/connect-src 'self' ws:\/\/127\.0\.0\.1:\*/.test(html)) {
    problems.push("apps/desktop/renderer/index.html: CSP 必须放行同源文档与本机 WebSocket");
  }

  const rendererDir = join(desktop, 'renderer');
  for (const file of listFilesWithExtensions(rendererDir, ['.js', '.html'])) {
    const source = readFileSync(file, 'utf8');
    const rel = relative(root, file);
    if (/\brequire\s*\(/.test(source)) problems.push(`${rel}: 渲染层禁止 require`);
    if (/from\s+['"]node:/.test(source)) problems.push(`${rel}: 渲染层禁止导入 node:`);
    if (/\bprocess\s*\./.test(source)) problems.push(`${rel}: 渲染层禁止使用 process`);
  }

  const htmlSource = readFileSync(join(desktop, 'renderer/index.html'), 'utf8');
  if (!/src="\/client\/app\.js"/.test(htmlSource)) {
    problems.push('apps/desktop/renderer/index.html: 必须加载 app://once 下的 /client/app.js');
  }

  const clientDir = join(desktop, 'src/client');
  for (const file of listTs(clientDir)) {
    const source = readFileSync(file, 'utf8');
    const rel = relative(root, file);
    if (/from\s+['"]node:/.test(source)) problems.push(`${rel}: 渲染层客户端禁止导入 node:`);
    if (/from\s+['"]electron['"]/.test(source)) problems.push(`${rel}: 渲染层客户端禁止导入 electron`);
    if (/\bprocess\s*\./.test(source)) problems.push(`${rel}: 渲染层客户端禁止使用 process`);
    if (/\.innerHTML\s*=/.test(source)) problems.push(`${rel}: 禁止 innerHTML（模型输出必须走 textContent）`);
    if (/insertAdjacentHTML/.test(source)) problems.push(`${rel}: 禁止 insertAdjacentHTML`);
    if (/\bnew Function\s*\(/.test(source) || /\beval\s*\(/.test(source)) {
      problems.push(`${rel}: 禁止动态代码执行`);
    }
  }

  const preloadPath = join(desktop, 'runtime/preload.cjs');
  if (!existsSync(preloadPath)) {
    problems.push('apps/desktop/runtime/preload.cjs 缺失');
  } else {
    const preload = readFileSync(preloadPath, 'utf8');
    if (!/contextBridge\.exposeInMainWorld\('once'/.test(preload)) {
      problems.push('apps/desktop/runtime/preload.cjs: 必须通过 contextBridge 暴露 once');
    }
    if (/exposeInMainWorld\([^)]*ipcRenderer/.test(preload)) {
      problems.push('apps/desktop/runtime/preload.cjs: 禁止直接暴露 ipcRenderer');
    }
  }
  summary.push('desktop security: renderer 无 Node、严格 CSP、沙箱、preload 最小面');
}

/** 桌面打包配置必须存在，asar 解包运行时代码与依赖，并带图标。 */
function checkDesktopPackaging() {
  const desktop = join(root, 'apps/desktop');
  const configPath = join(desktop, 'electron-builder.yml');
  if (!existsSync(configPath)) {
    problems.push('apps/desktop/electron-builder.yml 缺失');
    return;
  }
  const config = readFileSync(configPath, 'utf8');
  const required = [
    [/^appId:\s*\S+/m, 'appId'],
    [/^productName:\s*\S+/m, 'productName'],
    [/^asar:\s*true/m, 'asar: true'],
    [/asarUnpack:/, 'asarUnpack'],
    [/- dist\/\*\*\/\*/m, 'asarUnpack dist'],
    [/- runtime\/\*\*\/\*/m, 'asarUnpack runtime'],
    [/- node_modules\/\*\*\/\*/m, 'asarUnpack node_modules'],
    [/- plugin-docs\/\*\*\/\*/m, 'files plugin-docs'],
    [/- target: nsis/m, 'NSIS target'],
    [/- target: dmg/m, 'DMG target'],
    [/hardenedRuntime:\s*true/m, 'hardenedRuntime'],
    [/notarize:\s*true/m, 'notarize'],
  ];
  for (const [pattern, label] of required) {
    if (!pattern.test(config)) problems.push(`apps/desktop/electron-builder.yml: 缺少 ${label}`);
  }
  if (/identity:\s*null/m.test(config)) {
    problems.push('apps/desktop/electron-builder.yml: 不应固定 identity: null（会阻止签名构建）');
  }
  if (!existsSync(join(desktop, 'build/icon.png'))) {
    problems.push('apps/desktop/build/icon.png 缺失');
  }
  const stagePath = join(desktop, 'scripts/stage.mjs');
  if (!existsSync(stagePath)) {
    problems.push('apps/desktop/scripts/stage.mjs 缺失');
  } else {
    const stage = readFileSync(stagePath, 'utf8');
    if (!/node_modules/.test(stage) || !/['"]ws['"]/.test(stage)) {
      problems.push('apps/desktop/scripts/stage.mjs: staging 必须包含 workspace 包与 ws');
    }
    if (!/plugin-docs/.test(stage)) {
      problems.push('apps/desktop/scripts/stage.mjs: staging 必须复制 plugin-docs');
    }
  }
  const packPath = join(desktop, 'scripts/pack.mjs');
  if (!existsSync(packPath)) {
    problems.push('apps/desktop/scripts/pack.mjs 缺失');
  } else {
    const pack = readFileSync(packPath, 'utf8');
    if (!/'--publish'/.test(pack) || !/'never'/.test(pack)) {
      problems.push('apps/desktop/scripts/pack.mjs: 必须显式 --publish never');
    }
    if (!/signingVars/.test(pack) || !/delete env\[name\]/.test(pack)) {
      problems.push('apps/desktop/scripts/pack.mjs: 必须过滤空字符串签名变量');
    }
  }
  summary.push('desktop packaging: appId/asar/unpack/dmg/nsis/staging/pack 配置完整');
}

/** tag 发布流水线必须存在，并包含版本注入、checksum 与 draft release。 */
function checkReleasePipeline() {
  const releasePath = join(root, '.github/workflows/release.yml');
  if (!existsSync(releasePath)) {
    problems.push('.github/workflows/release.yml 缺失');
    return;
  }
  const release = readFileSync(releasePath, 'utf8');
  const required = [
    [/tags:/, 'tag 触发'],
    [/ONCE_DESKTOP_VERSION/, 'tag 版本注入'],
    [/smoke:installer/, '发布前安装冒烟'],
    [/scripts\/checksums\.mjs/, 'checksum'],
    [/scripts\/collect-artifacts\.mjs/, 'artifact 收集'],
    [/path: release-artifacts\/\*/, '扁平 artifact'],
    [/gh release create/, 'draft release'],
    [/--draft/, 'draft release 标记'],
  ];
  for (const [pattern, label] of required) {
    if (!pattern.test(release)) problems.push(`release.yml: 缺少 ${label}`);
  }
  if (!existsSync(join(root, '.github/workflows/release-sign.yml'))) {
    problems.push('.github/workflows/release-sign.yml 缺失');
  }
  for (const file of ['scripts/release-notes.mjs', 'scripts/checksums.mjs']) {
    if (!existsSync(join(root, file))) problems.push(`${file} 缺失`);
  }
  summary.push('release pipeline: tag → 打包/安装冒烟 → checksum → draft release');
}

function listFilesWithExtensions(dir, extensions) {
  if (!isDirectory(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesWithExtensions(path, extensions));
    else if (extensions.includes(extname(entry.name))) out.push(path);
  }
  return out;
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
