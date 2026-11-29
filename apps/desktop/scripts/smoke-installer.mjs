#!/usr/bin/env node
/** 安装冒烟：挂载 dmg / 静默安装 NSIS，运行已安装的应用并验证宿主链路。 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultEndpointPath, readHostEndpoint } from '@once/protocol';

const desktopDir = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(desktopDir, '.stage', 'out');
const workDir = await mkdtemp(join(tmpdir(), 'once-installer-smoke-'));
const dataDir = join(workDir, 'data');
await mkdir(dataDir, { recursive: true });

let cleanup = async () => undefined;
let binary;

try {
  if (process.platform === 'darwin') {
    const dmg = await findFile(outDir, (name) => name.endsWith('.dmg'));
    if (!dmg) throw new Error(`找不到 dmg（${outDir}）`);
    const mount = join(workDir, 'mnt');
    await mkdir(mount, { recursive: true });
    console.log(`installer smoke: 挂载 ${dmg}`);
    run('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, dmg], '挂载 dmg 失败');
    cleanup = async () => {
      run('hdiutil', ['detach', mount, '-force'], '卸载 dmg 失败', false);
    };
    binary = join(mount, 'once.app', 'Contents', 'MacOS', 'once');
    if (!existsSync(binary)) throw new Error(`dmg 中没有 once.app：${mount}`);
  } else if (process.platform === 'win32') {
    const installer = await findFile(outDir, (name) => name.endsWith('-setup.exe'));
    if (!installer) throw new Error(`找不到 NSIS 安装包（${outDir}）`);
    const installDir = `C:\\once-smoke-${process.pid}`;
    console.log(`installer smoke: 静默安装到 ${installDir}`);
    run(installer, ['/S', `/D=${installDir}`], 'NSIS 静默安装失败');
    binary = join(installDir, 'once.exe');
    await waitForFile(binary, 30_000);
    if (!existsSync(binary)) throw new Error(`安装目录中没有 once.exe：${installDir}`);
    cleanup = async () => {
      await rm(installDir, { recursive: true, force: true });
    };
  } else {
    throw new Error(`不支持的平台：${process.platform}`);
  }

  console.log(`installer smoke: 启动 ${binary}`);
  const code = await runApp(binary, dataDir);
  if (code !== 0) throw new Error(`已安装应用退出码 ${code}`);
  const endpoint = await readHostEndpoint(defaultEndpointPath(dataDir)).catch(() => undefined);
  if (endpoint) throw new Error(`退出后仍遗留 endpoint（pid ${endpoint.pid}）`);
  console.log('installer smoke: 通过');
} catch (err) {
  console.error(`installer smoke: 失败：${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await cleanup();
  await rm(workDir, { recursive: true, force: true });
}

function run(command, args, message, required = true) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.status !== 0 && required) {
    throw new Error(`${message}（code=${String(result.status)}）`);
  }
}

function runApp(binaryPath, installDataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(binaryPath, ['--smoke'], {
      cwd: workDir,
      env: {
        ...process.env,
        ONCE_DESKTOP_SMOKE: '1',
        ONCE_DESKTOP_DATA_DIR: installDataDir,
        ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      },
      stdio: 'inherit',
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('已安装应用冒烟超时'));
    }, 120_000);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function waitForFile(path, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function findFile(dir, predicate) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isFile() && predicate(entry.name)) return path;
    if (entry.isDirectory()) {
      const nested = await findFile(path, predicate);
      if (nested) return nested;
    }
  }
  return undefined;
}
