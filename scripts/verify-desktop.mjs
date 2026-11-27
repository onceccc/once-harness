#!/usr/bin/env node
/**
 * Desktop 服务端的端到端验证。
 *
 * 覆盖 CI 目前缺失的一条链路：HTTP 接口 → SSE 事件流 → 工具执行 → 审批 → 收尾。
 * 这些能力此前只在 macOS 上手工跑过，没有进入双平台回归。
 *
 * 做法：真实启动 server.ts 子进程，用真实 HTTP 请求驱动，不 mock 任何内部组件。
 * 任何断言失败都以非零码退出，供 CI 捕获。
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = Number(process.env.VERIFY_PORT ?? 4399);
const BASE = `http://127.0.0.1:${PORT}`;
const READY_TIMEOUT_MS = 40_000;
const TURN_TIMEOUT_MS = 90_000;

const log = (message) => console.log(`[verify-desktop] ${message}`);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await sleep(150);
  }
  throw new Error(`等待「${label}」超时（${timeoutMs}ms）`);
}

async function waitForServer(deadline) {
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}/api/state`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
    } catch {
      // 还没起来
    }
    await sleep(300);
  }
  throw new Error('服务未在超时内就绪');
}

/** 解析 SSE 流，把每个 data 帧 JSON 化后推入数组。 */
async function consumeSse(url, sink, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) throw new Error(`SSE 连接失败：${response.status}`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const raw = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf('\n\n');

        const dataLine = raw.split('\n').find((line) => line.startsWith('data:'));
        if (!dataLine) continue;
        const payload = dataLine.slice(5).trim();
        if (!payload) continue;
        try {
          sink.push(JSON.parse(payload));
        } catch {
          // 忽略非 JSON 帧
        }
      }
    }
  } catch (error) {
    if (signal.aborted) return;
    throw error;
  }
}

async function main() {
  const workdir = await mkdtemp(join(tmpdir(), 'oh-verify-desktop-'));
  const events = [];
  const controller = new AbortController();

  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      'apps/desktop/src/server.ts',
      '--port',
      String(PORT),
      '--cwd',
      workdir,
      '--data-dir',
      join(workdir, '.once-harness'),
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  const serverOutput = [];
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk) => serverOutput.push(chunk));
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk) => serverOutput.push(chunk));

  try {
    await waitForServer(Date.now() + READY_TIMEOUT_MS);
    log('服务已就绪');

    // ---- 1. 静态接口 ----
    const state = await (await fetch(`${BASE}/api/state`)).json();
    assert.ok(typeof state.sessionId === 'string' && state.sessionId.length > 0, 'state.sessionId 缺失');
    assert.ok(Array.isArray(state.tools) && state.tools.length >= 6, '内置工具未全部注册');
    assert.equal(state.provider, 'mock', '默认应为 mock provider');
    log(`state 正常：${state.tools.length} 个工具，会话 ${state.sessionId}`);

    const tree = await (await fetch(`${BASE}/api/tree`)).json();
    assert.ok(Array.isArray(tree.files), 'tree.files 应为数组');
    log(`tree 正常：${tree.files.length} 个文件`);

    // ---- 2. 事件流 ----
    void consumeSse(`${BASE}/events`, events, controller.signal).catch((error) => {
      console.error(`[verify-desktop] SSE 消费异常：${error.message}`);
    });
    await sleep(300);

    // ---- 3. 提交任务 ----
    const submit = await fetch(`${BASE}/api/turn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '验证 desktop 链路' }),
    });
    assert.equal(submit.status, 202, '提交任务应返回 202');
    log('任务已提交');

    // ---- 4. 审批链路（mock 脚本第二步是 bash，risk=ask）----
    const approval = await waitFor(
      () => events.find((event) => event.type === 'approval.request'),
      TURN_TIMEOUT_MS,
      'approval.request',
    );
    assert.ok(approval.request.callId, '审批请求缺少 callId');
    log(`收到审批请求：${approval.request.toolName}`);

    const approve = await fetch(`${BASE}/api/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callId: approval.request.callId, allowed: true }),
    });
    assert.equal(approve.status, 200, '审批接口应返回 200');

    // ---- 5. 收尾 ----
    const finished = await waitFor(
      () => events.find((event) => event.type === 'turn.finished'),
      TURN_TIMEOUT_MS,
      'turn.finished',
    );
    assert.equal(finished.stopReason, 'end_turn', `意外结束原因：${finished.stopReason}`);

    await waitFor(() => events.find((event) => event.type === 'turn.idle'), 20_000, 'turn.idle');

    const toolCompleted = events.filter((event) => event.type === 'tool.completed');
    assert.ok(toolCompleted.length >= 2, `应至少完成 2 次工具调用，实际 ${toolCompleted.length}`);

    const bashResult = toolCompleted.find((event) => event.toolName === 'bash');
    assert.ok(bashResult, '未执行 bash 工具');
    // 这条断言正是 Windows 上暴露「detached 导致输出丢失」的地方
    assert.ok(
      bashResult.result.content.includes('once-harness-desktop-ok'),
      `bash 输出丢失：${JSON.stringify(bashResult.result.content)}`,
    );

    log(`工具调用 ${toolCompleted.length} 次，bash 输出正常`);
    log(`事件总数 ${events.length}`);
    log('全部断言通过');
  } catch (error) {
    console.error(`\n[verify-desktop] 断言失败：${error.message}`);
    console.error(`[verify-desktop] 已收到事件：${events.map((event) => event.type).join(', ') || '（无）'}`);
    if (serverOutput.length > 0) {
      console.error('[verify-desktop] 服务端输出：\n' + serverOutput.join('').slice(-3000));
    }
    throw error;
  } finally {
    controller.abort();
    child.kill();
    await rm(workdir, { recursive: true, force: true });
  }
}

main().catch(() => {
  process.exitCode = 1;
});
