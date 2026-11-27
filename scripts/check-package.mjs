#!/usr/bin/env node
/**
 * 打包产物存在性检查。
 *
 * electron-builder 在「产物缺失」时未必返回非零码（例如 target 被配置覆盖），
 * 所以这里显式断言关键文件存在，避免 CI 绿灯但实际没打出包。
 *
 * 目录名会随架构变化（`mac` / `mac-arm64` / `win-unpacked`），
 * 因此不写死路径，而是扫描 release/ 发现实际产物。
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const RELEASE_DIR = 'release';
const isWindows = process.platform === 'win32';

function subdirs(prefix) {
  if (!existsSync(RELEASE_DIR)) return [];
  return readdirSync(RELEASE_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
    .map((entry) => entry.name);
}

/** 在 release/mac* 下找到 .app 与其内的 app.asar。 */
function findMacApp() {
  for (const dir of subdirs('mac')) {
    const appDir = join(RELEASE_DIR, dir, 'once-harness.app');
    if (!existsSync(appDir)) continue;
    const asar = join(appDir, 'Contents', 'Resources', 'app.asar');
    return { appDir, asar, found: existsSync(asar) };
  }
  return null;
}

function findWindowsApp() {
  for (const dir of subdirs('win')) {
    if (!dir.includes('unpacked')) continue;
    const exe = join(RELEASE_DIR, dir, 'once-harness.exe');
    const asar = join(RELEASE_DIR, dir, 'resources', 'app.asar');
    if (existsSync(exe)) return { exe, asar, found: existsSync(asar) };
  }
  return null;
}

function report(label, path, kind = 'file') {
  if (!existsSync(path)) {
    console.error(`[check-package] 缺失 ${label}：${path}`);
    return false;
  }
  const stat = statSync(path);
  const size = kind === 'file' ? ` (${(stat.size / 1024 / 1024).toFixed(2)} MB)` : '';
  console.log(`[check-package] ${label}: ${path}${size}`);
  return true;
}

let ok = true;

if (isWindows) {
  const target = findWindowsApp();
  if (!target) {
    console.error(`[check-package] 未在 ${RELEASE_DIR}/win-*/ 下找到 once-harness.exe`);
    ok = false;
  } else {
    ok = report('主程序', target.exe) && ok;
    ok = report('asar 包', target.asar) && ok;
  }
} else {
  const target = findMacApp();
  if (!target) {
    console.error(`[check-package] 未在 ${RELEASE_DIR}/mac*/ 下找到 once-harness.app`);
    ok = false;
  } else {
    ok = report('应用包', target.appDir, 'dir') && ok;
    ok = report('asar 包', target.asar) && ok;
  }
}

if (ok) {
  console.log('[check-package] 打包产物完整');
} else {
  console.error('[check-package] 打包产物不完整');
  process.exitCode = 1;
}
