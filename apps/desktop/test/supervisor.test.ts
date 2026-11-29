import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HostSupervisor,
  type HostChild,
  type HostSupervisorSnapshot,
  type RestartPolicy,
} from '@once/desktop';

const FAST: Partial<RestartPolicy> = {
  baseDelayMs: 5,
  maxDelayMs: 20,
  readyTimeoutMs: 200,
  stopTimeoutMs: 20,
  maxRestarts: 3,
};

class FakeChild implements HostChild {
  readonly pid: number;
  readonly received: unknown[] = [];
  killed = false;
  private readonly messageHandlers = new Set<(message: unknown) => void>();
  private readonly exitHandlers = new Set<(code: number | null) => void>();

  constructor(id: number) {
    this.pid = 1_000 + id;
  }

  postMessage(message: unknown): void {
    this.received.push(message);
  }

  onMessage(handler: (message: unknown) => void): () => void {
    this.messageHandlers.add(handler);
    return () => {
      this.messageHandlers.delete(handler);
    };
  }

  onExit(handler: (code: number | null) => void): () => void {
    this.exitHandlers.add(handler);
    return () => {
      this.exitHandlers.delete(handler);
    };
  }

  kill(): void {
    this.killed = true;
  }

  emitMessage(message: unknown): void {
    for (const handler of [...this.messageHandlers]) handler(message);
  }

  emitExit(code = 0): void {
    for (const handler of [...this.exitHandlers]) handler(code);
  }

  ready(overrides: { url?: string } = {}): void {
    this.emitMessage(readyMessage(this.pid, overrides.url));
  }
}

function readyMessage(pid: number, url = 'ws://127.0.0.1:4321'): unknown {
  return {
    type: 'ready',
    ipcVersion: 1,
    endpoint: { url, token: `token-${pid}`, pid, startedAt: Date.now() },
    plugins: [],
    capabilities: { tools: ['echo'], providers: ['mock'], commands: [] },
    protocolVersion: 1,
  };
}

function harness(restart: Partial<RestartPolicy> = {}): {
  supervisor: HostSupervisor;
  children: FakeChild[];
  states: HostSupervisorSnapshot[];
} {
  const children: FakeChild[] = [];
  const states: HostSupervisorSnapshot[] = [];
  const supervisor = new HostSupervisor({
    entry: '/fake/host.js',
    fork: () => {
      const child = new FakeChild(children.length + 1);
      children.push(child);
      return child;
    },
    restart: { ...FAST, ...restart },
    onState: (snapshot) => states.push(snapshot),
  });
  return { supervisor, children, states };
}

async function until(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待条件超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('就绪握手暴露本机 endpoint', async () => {
  const { supervisor, children } = harness();
  const started = supervisor.start();
  assert.equal(children.length, 1);
  children[0]?.ready();
  const endpoint = await started;
  assert.equal(endpoint.pid, children[0]?.pid);
  assert.equal(supervisor.snapshot().state, 'ready');
  assert.equal(supervisor.snapshot().endpoint?.url, 'ws://127.0.0.1:4321');
  const stopped = supervisor.stop();
  children[0]?.emitExit(0);
  await stopped;
});

test('非本机 endpoint 被拒绝并重启', async () => {
  const { supervisor, children } = harness({ maxRestarts: 2 });
  const started = supervisor.start();
  children[0]?.ready({ url: 'ws://example.com:4321' });
  assert.equal(children[0]?.killed, true);
  await until(() => children.length === 2);
  children[1]?.ready();
  const endpoint = await started;
  assert.equal(endpoint.pid, children[1]?.pid);
  assert.ok(supervisor.snapshot().restarts >= 1);
  const stopped = supervisor.stop();
  children[1]?.emitExit(0);
  await stopped;
});

test('宿主崩溃后按退避重启并更新 endpoint', async () => {
  const { supervisor, children, states } = harness();
  const started = supervisor.start();
  children[0]?.ready();
  const first = await started;

  children[0]?.emitExit(1);
  assert.equal(supervisor.snapshot().state, 'restarting');
  assert.equal(supervisor.snapshot().endpoint, undefined);
  await until(() => children.length === 2);
  children[1]?.ready();
  await until(() => supervisor.snapshot().state === 'ready');
  const snapshot = supervisor.snapshot();
  assert.notEqual(snapshot.endpoint?.pid, first.pid);
  assert.equal(snapshot.restarts, 1);
  assert.ok(states.some((state) => state.state === 'restarting'));
  const stopped = supervisor.stop();
  children[1]?.emitExit(0);
  await stopped;
});

test('error 消息触发重启；连续失败进入 failed', async () => {
  const { supervisor, children } = harness({ maxRestarts: 1 });
  const started = supervisor.start();
  children[0]?.emitMessage({ type: 'error', ipcVersion: 1, message: 'boom' });
  await until(() => children.length === 2);
  children[1]?.emitMessage({ type: 'error', ipcVersion: 1, message: 'boom again' });
  await assert.rejects(started, /boom again/);
  assert.equal(supervisor.snapshot().state, 'failed');
  assert.match(supervisor.snapshot().lastError ?? '', /boom again/);
});

test('就绪超时会杀掉宿主并重试', async () => {
  const { supervisor, children } = harness({ readyTimeoutMs: 20, maxRestarts: 2 });
  const started = supervisor.start();
  await until(() => children.length === 2);
  assert.equal(children[0]?.killed, true);
  children[1]?.ready();
  await started;
  assert.equal(supervisor.snapshot().state, 'ready');
  const stopped = supervisor.stop();
  children[1]?.emitExit(0);
  await stopped;
});

test('stop 发送 shutdown 并等待退出，不再重启', async () => {
  const { supervisor, children } = harness();
  const started = supervisor.start();
  children[0]?.ready();
  await started;

  const stopped = supervisor.stop();
  await until(() => children[0]?.received.some((message) => isShutdown(message)) === true);
  children[0]?.emitExit(0);
  await stopped;
  assert.equal(supervisor.snapshot().state, 'stopped');
  assert.equal(supervisor.snapshot().endpoint, undefined);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(children.length, 1);
});

test('stop 超时后强制终止', async () => {
  const { supervisor, children } = harness({ stopTimeoutMs: 10 });
  const started = supervisor.start();
  children[0]?.ready();
  await started;

  const stopped = supervisor.stop();
  await stopped;
  assert.equal(children[0]?.killed, true);
  assert.equal(supervisor.snapshot().state, 'stopped');
});

test('重启等待期间 stop 会取消重试', async () => {
  const { supervisor, children } = harness({ baseDelayMs: 50 });
  const started = supervisor.start();
  children[0]?.ready();
  await started;
  children[0]?.emitExit(1);
  await supervisor.stop();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(children.length, 1);
  assert.equal(supervisor.snapshot().state, 'stopped');
});

function isShutdown(message: unknown): boolean {
  if (typeof message !== 'object' || message === null) return false;
  return (message as { type?: unknown }).type === 'shutdown';
}
