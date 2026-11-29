#!/usr/bin/env node
/** 启动真实 Electron：验证 utilityProcess 宿主、渲染层 WS 连接与崩溃重启。 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';
import { defaultEndpointPath, readHostEndpoint } from '@once/protocol';

const appPath = dirname(dirname(fileURLToPath(import.meta.url)));
const dataDir = await mkdtemp(join(tmpdir(), 'once-desktop-smoke-'));
const timeoutMs = 120_000;

console.log(`desktop smoke: 启动 Electron（${dataDir}）`);
const child = spawn(electronPath, [appPath, '--smoke'], {
  env: {
    ...process.env,
    ONCE_DESKTOP_SMOKE: '1',
    ONCE_DESKTOP_DATA_DIR: dataDir,
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
  },
  stdio: 'inherit',
});

let finished = false;
const timer = setTimeout(() => {
  console.error(`desktop smoke: 超时（${timeoutMs}ms）`);
  child.kill('SIGKILL');
}, timeoutMs);

child.on('error', (error) => {
  console.error(`desktop smoke: 无法启动 Electron：${error.message}`);
  process.exitCode = 1;
});

child.on('exit', async (code, signal) => {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  let endpoint;
  try {
    endpoint = await readHostEndpoint(defaultEndpointPath(dataDir));
  } catch {
    endpoint = undefined;
  }
  await rm(dataDir, { recursive: true, force: true });
  if (code !== 0) {
    console.error(`desktop smoke: 失败（code=${String(code)} signal=${String(signal)}）`);
    process.exitCode = 1;
    return;
  }
  if (endpoint) {
    console.error(`desktop smoke: 退出后仍遗留 endpoint（pid ${endpoint.pid}）`);
    process.exitCode = 1;
    return;
  }
  console.log('desktop smoke: 通过');
});
