#!/usr/bin/env node
/**
 * 构建产物验证。
 *
 * 目的：确认 `npm run build` 产出的 dist/server.mjs 能独立运行——
 * 不依赖 tsx、不依赖 tsconfig paths、不依赖源码目录结构。
 *
 * 这是打包链路的最后一道防线：如果 esbuild 没能把 workspace 包正确内联，
 * 或 renderer 没被复制到 dist/，这里会立刻失败，而不是等到用户装上 app 才发现。
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const PORT = Number(process.env.VERIFY_PORT ?? 4396);
const BASE = `http://127.0.0.1:${PORT}`;
const ENTRY = resolve('apps/desktop/dist/server.mjs');

const log = (message) => console.log(`[verify-build] ${message}`);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForServer(deadline) {
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}/api/state`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
    } catch {
      // 未就绪
    }
    await sleep(250);
  }
  throw new Error('构建产物未能在超时内启动');
}

async function main() {
  assert.ok(existsSync(ENTRY), `构建产物不存在：${ENTRY}（请先运行 npm run build）`);
  assert.ok(existsSync(resolve('apps/desktop/dist/server.mjs')), 'server.mjs 缺失');

  const rendererIndex = resolve('apps/desktop/dist/renderer/index.html');
  assert.ok(existsSync(rendererIndex), `renderer 未复制到 dist：${rendererIndex}`);

  const workdir = await mkdtemp(join(tmpdir(), 'oh-verify-build-'));
  const child = spawn(process.execPath, [ENTRY, '--port', String(PORT), '--cwd', workdir], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const output = [];
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk) => output.push(chunk));
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk) => output.push(chunk));

  try {
    await waitForServer(Date.now() + 30_000);
    log('构建产物已启动');

    const state = await (await fetch(`${BASE}/api/state`)).json();
    assert.ok(typeof state.sessionId === 'string' && state.sessionId.length > 0, 'sessionId 缺失');
    assert.ok(Array.isArray(state.tools) && state.tools.length >= 6, '工具未随产物内联');
    log(`state 正常：${state.tools.length} 个工具`);

    for (const path of ['/', '/app.js', '/styles.css']) {
      const response = await fetch(`${BASE}${path}`);
      assert.equal(response.status, 200, `${path} 返回 ${response.status}`);
    }
    log('renderer 静态资源可访问');

    log('全部断言通过');
  } catch (error) {
    console.error(`\n[verify-build] 失败：${error.message}`);
    if (output.length > 0) console.error('[verify-build] 进程输出：\n' + output.join('').slice(-2000));
    throw error;
  } finally {
    child.kill();
    await rm(workdir, { recursive: true, force: true });
  }
}

main().catch(() => {
  process.exitCode = 1;
});
