/**
 * 真实宿主进程集成：node:child_process 代替 utilityProcess，
 * 验证 WS 握手、会话落盘、SIGKILL 崩溃后重启与 session.resume。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ProtocolClient,
  defaultEndpointPath,
  readHostEndpoint,
  type InitializeResult,
} from '@once/protocol';
import { HostSupervisor, createNodeHostChildFactory, type HostSupervisorSnapshot } from '@once/desktop';

const ENTRY = fileURLToPath(new URL('../dist/host-main.js', import.meta.url));

test('真实宿主：会话、崩溃重启与恢复', { timeout: 90_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'once-desktop-test-'));
  const home = join(root, 'home');
  const dataDir = join(root, 'data');
  const workspace = join(root, 'work');
  await mkdir(home, { recursive: true });
  await mkdir(workspace, { recursive: true });

  const supervisor = new HostSupervisor({
    entry: ENTRY,
    fork: createNodeHostChildFactory({ forwardOutput: false }),
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      ONCE_DESKTOP_DATA_DIR: dataDir,
      ONCE_DESKTOP_CWD: workspace,
    },
    restart: { baseDelayMs: 50, maxDelayMs: 200, readyTimeoutMs: 30_000, stopTimeoutMs: 5_000 },
  });
  t.after(async () => {
    await supervisor.stop().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });

  const first = await supervisor.start();
  assert.equal(supervisor.snapshot().state, 'ready');

  const endpointFile = await readHostEndpoint(defaultEndpointPath(dataDir));
  assert.equal(endpointFile?.token, first.token);
  assert.equal(endpointFile?.pid, first.pid);

  const client = await ProtocolClient.connect(first.url, {
    token: first.token,
    client: { name: 'desktop-test', capabilities: ['admin', 'approval'] },
  });
  t.after(async () => client.close().catch(() => undefined));

  const initialized = client.initialized as InitializeResult;
  assert.equal(initialized.protocolVersion, 1);
  assert.ok(initialized.plugins.some((plugin) => plugin.id === '@once/plugin-store-jsonl'));

  const created = await client.request<{ sessionId: string }>('session.create', {
    cwd: workspace,
  });
  const events: Array<{ type?: string; sessionId?: string; reason?: string }> = [];
  client.onNotification((message) => {
    if (message.method === 'event') {
      events.push(message.params as { type?: string });
    }
  });
  await client.request('session.subscribe', { sessionId: created.sessionId });
  await client.request('turn.submit', { sessionId: created.sessionId, input: 'hello' });
  await waitUntil(
    () => events.some((event) => event.type === 'turn.finished'),
    20_000,
    'turn 未结束',
  );
  const finished = events.find((event) => event.type === 'turn.finished');
  assert.equal(finished?.reason, 'stop');

  const listed = await client.request<{ sessions: Array<{ id: string }> }>('session.list', {});
  assert.ok(listed.sessions.some((session) => session.id === created.sessionId));
  await client.close();

  // 给持久化批处理一个落盘窗口，再模拟宿主崩溃。
  await new Promise((resolve) => setTimeout(resolve, 300));
  process.kill(first.pid as number, 'SIGKILL');

  const second = await waitForEndpoint(
    supervisor,
    (snapshot) => snapshot.state === 'ready' && snapshot.endpoint?.pid !== first.pid,
    30_000,
  );
  assert.ok(supervisor.snapshot().restarts >= 1);
  assert.notEqual(second.token, first.token);

  const resumedClient = await ProtocolClient.connect(second.url, {
    token: second.token,
    client: { name: 'desktop-test', capabilities: ['admin', 'approval'] },
  });
  t.after(async () => resumedClient.close().catch(() => undefined));

  const sessionsAfter = await resumedClient.request<{ sessions: Array<{ id: string }> }>(
    'session.list',
    {},
  );
  assert.ok(sessionsAfter.sessions.some((session) => session.id === created.sessionId));

  const resumed = await resumedClient.request<{
    sessionId: string;
    messages: Array<{ role: string; blocks: Array<{ type: string; text?: string }> }>;
  }>('session.resume', { sessionId: created.sessionId });
  assert.equal(resumed.sessionId, created.sessionId);
  assert.ok(resumed.messages.length >= 2);
  const assistantText = resumed.messages
    .filter((message) => message.role === 'assistant')
    .flatMap((message) => message.blocks)
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('');
  assert.match(assistantText, /已完成工具调用/);

  await resumedClient.close();
  await supervisor.stop();
  assert.equal(supervisor.snapshot().state, 'stopped');
  assert.equal(await readHostEndpoint(defaultEndpointPath(dataDir)), undefined);
});

async function waitForEndpoint(
  supervisor: HostSupervisor,
  predicate: (snapshot: HostSupervisorSnapshot) => boolean,
  timeoutMs: number,
): Promise<NonNullable<HostSupervisorSnapshot['endpoint']>> {
  const endpoint = await waitFor(
    () => {
      const snapshot = supervisor.snapshot();
      return predicate(snapshot) ? snapshot.endpoint : undefined;
    },
    timeoutMs,
    '宿主未在崩溃后恢复',
  );
  assert.ok(endpoint);
  return endpoint;
}

async function waitFor<T>(
  probe: () => T | undefined,
  timeoutMs: number,
  message: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = probe();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(message);
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs: number,
  message: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(message);
}
