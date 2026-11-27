#!/usr/bin/env node
/**
 * 打包产物存在性检查。
 *
 * electron-builder 在「产物缺失」时未必返回非零码（例如 target 被配置覆盖），
 * 所以这里显式断言关键文件存在，避免 CI 绿灯但实际没打出包。
 *
 * 目录名与文件名会随架构、版本、target 变化（`mac` / `mac-arm64` / `*.dmg` / `*.exe`），
 * 因此不写死路径，而是扫描 release/ 发现实际产物。
 *
 * 检查优先级：
 *   macOS  : .dmg 安装包 > .app 目录 + asar
 *   Windows: 便携 .exe > win-unpacked/ + asar
 * 这样可以先只产出目录（--dir），后续切成安装包时脚本无需改动。
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const RELEASE_DIR = 'release';
const isWindows = process.platform === 'win32';

if (!existsSync(RELEASE_DIR)) {
  console.error(`[check-package] 目录不存在：${RELEASE_DIR}`);
  process.exit(1);
}

const entries = readdirSync(RELEASE_DIR);

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

function report(label, path, kind = 'file') {
  if (!existsSync(path)) {
    console.error(`[check-package] 缺失 ${label}：${path}`);
    return false;
  }
  const stat = statSync(path);
  console.log(`[check-package] ${label}: ${path}${kind === 'file' ? ` (${mb(stat.size)})` : ''}`);
  return true;
}

/** 找到 release/mac* 下的 .app 及其 asar、图标。 */
function findMacApp() {
  for (const dir of entries.filter((name) => name.startsWith('mac'))) {
    const appDir = join(RELEASE_DIR, dir, 'once-harness.app');
    if (!existsSync(appDir)) continue;
    return {
      appDir,
      asar: join(appDir, 'Contents', 'Resources', 'app.asar'),
      icon: join(appDir, 'Contents', 'Resources', 'icon.icns'),
    };
  }
  return null;
}

function findWindowsUnpacked() {
  for (const dir of entries.filter((name) => name.startsWith('win'))) {
    const exe = join(RELEASE_DIR, dir, 'once-harness.exe');
    if (!existsSync(exe)) continue;
    return { exe, asar: join(RELEASE_DIR, dir, 'resources', 'app.asar') };
  }
  return null;
}

let ok = true;

if (isWindows) {
  // 优先认 NSIS 安装包（文件名以 -setup.exe 结尾），
  // 兼容仍有 portable 产物的场景，两者都没有才算失败。
  const setup = entries.find((name) => /setup.*\.exe$/i.test(name));
  const anyExe = entries.find((name) => name.toLowerCase().endsWith('.exe'));
  const installer = setup ?? anyExe;
  const unpacked = findWindowsUnpacked();

  if (installer) {
    ok = report(setup ? 'NSIS 安装包' : '便携安装包', join(RELEASE_DIR, installer)) && ok;
  }

  if (unpacked) {
    ok = report('主程序', unpacked.exe) && ok;
    ok = report('asar 包', unpacked.asar) && ok;
  }

  if (!installer && !unpacked) {
    console.error('[check-package] 既没有安装包，也没有 win-unpacked 目录');
    ok = false;
  }
} else {
  const dmg = entries.find((name) => name.toLowerCase().endsWith('.dmg'));
  const app = findMacApp();

  if (dmg) {
    ok = report('dmg 安装包', join(RELEASE_DIR, dmg)) && ok;
  }

  if (app) {
    ok = report('应用包', app.appDir, 'dir') && ok;
    ok = report('asar 包', app.asar) && ok;
    // 图标没进包时 electron-builder 不报错，只在 Dock 上显示默认 Electron 图标。
    // 这类问题不实际安装看不出来，因此显式断言。
    ok = report('应用图标', app.icon) && ok;
  }

  if (!dmg && !app) {
    console.error('[check-package] 既没有 dmg，也没有 .app 目录');
    ok = false;
  }
}

if (ok) {
  console.log('[check-package] 打包产物完整');
} else {
  console.error('[check-package] 打包产物不完整');
  process.exitCode = 1;
}
