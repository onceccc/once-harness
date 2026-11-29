#!/usr/bin/env node
/** 运行打包后的应用（未安装），验证 asar、资源路径、utilityProcess 与宿主握手。 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultEndpointPath, readHostEndpoint } from '@once/protocol';

const desktopDir = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(desktopDir, '.stage', 'out');
const dataDir = await mkdtemp(join(tmpdir(), 'once-packaged-smoke-'));

const target = await locateApp(outDir);
if (!target) {
  console.error(`packaged smoke: 找不到打包产物（${outDir}），先运行 npm run package:desktop:dir`);
  process.exit(1);
}
if (!existsSync(target.asar)) {
  console.error(`packaged smoke: 缺少 app.asar（${target.asar}）`);
  process.exit(1);
}
console.log(`packaged smoke: 启动 ${target.binary}`);

let finished = false;
const child = spawn(target.binary, ['--smoke'], {
  cwd: dataDir,
  env: {
    ...process.env,
    ONCE_DESKTOP_SMOKE: '1',
    ONCE_DESKTOP_DATA_DIR: dataDir,
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
  },
  stdio: 'inherit',
});

const timer = setTimeout(() => {
  console.error('packaged smoke: 超时');
  child.kill('SIGKILL');
}, 120_000);

child.on('error', (error) => {
  console.error(`packaged smoke: 无法启动：${error.message}`);
  process.exitCode = 1;
});

child.on('exit', async (code, signal) => {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  const endpoint = await readHostEndpoint(defaultEndpointPath(dataDir)).catch(() => undefined);
  await rm(dataDir, { recursive: true, force: true });
  if (code !== 0) {
    console.error(`packaged smoke: 失败（code=${String(code)} signal=${String(signal)}）`);
    process.exitCode = 1;
    return;
  }
  if (endpoint) {
    console.error(`packaged smoke: 退出后仍遗留 endpoint（pid ${endpoint.pid}）`);
    process.exitCode = 1;
    return;
  }
  console.log('packaged smoke: 通过');
});

async function locateApp(out) {
  if (process.platform === 'darwin') {
    for (const entry of await safeReaddir(out)) {
      if (!entry.startsWith('mac')) continue;
      const appDir = join(out, entry, 'once.app');
      const binary = join(appDir, 'Contents', 'MacOS', 'once');
      if (existsSync(binary)) {
        return { binary, asar: join(appDir, 'Contents', 'Resources', 'app.asar') };
      }
    }
    return undefined;
  }
  if (process.platform === 'win32') {
    const binary = join(out, 'win-unpacked', 'once.exe');
    if (existsSync(binary)) {
      return { binary, asar: join(out, 'win-unpacked', 'resources', 'app.asar') };
    }
    return undefined;
  }
  return undefined;
}

async function safeReaddir(dir) {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}
