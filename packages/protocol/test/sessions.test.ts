import test from 'node:test';
import assert from 'node:assert/strict';
import type { HarnessEvent, Plugin } from '@once/kernel';
import { createHost, type Host } from '@once/host';
import {
  createProtocolServer,
  type JsonRpcNotification,
  type PeerRequestOptions,
  type ProtocolConnection,
  type ProtocolPeer,
  type ProtocolServer,
  type SessionSnapshot,
} from '@once/protocol';
import {
  createScriptedProvider,
  makePlugin,
  providerPlugin,
  testTool,
  toolsPlugin,
  waitFor,
} from '../../kernel/test/helpers.ts';

test('session.create / subscribe / turn.submit 推送事件并返回快照', async () => {
  const script = createScriptedProvider([{ text: 'hi' }, { text: 'again' }]);
  const fixture = await createFixture(script.provider);
  try {
    const { connection, peer } = await connect(fixture.server);
    const { sessionId } = await call<{ sessionId: string }>(connection, 'session.create', {});
    const subscribed = await call<{ snapshot: SessionSnapshot; tools: unknown[]; model: string }>(
      connection,
      'session.subscribe',
      { sessionId },
    );
    assert.equal(subscribed.snapshot.status, 'idle');
    assert.equal(subscribed.snapshot.messages.length, 0);
    assert.equal(subscribed.model, 'scripted/model');
    assert.deepEqual(
      (subscribed.tools as Array<{ name: string }>).map((tool) => tool.name),
      ['echo'],
    );

    const { turnId } = await call<{ turnId: string }>(connection, 'turn.submit', {
      sessionId,
      input: 'hello',
    });
    assert.ok(turnId);
    await waitFor(
      () => peerEvents(peer).some((event) => event.type === 'turn.finished'),
      1_000,
      'turn.finished 通知',
    );
    const types = peerEvents(peer).map((event) => event.type);
    assert.ok(types.includes('turn.started'));
    assert.ok(types.includes('message.committed'));
    assert.deepEqual(
      peerEvents(peer).map((event) => event.seq),
      [...peerEvents(peer).map((event) => event.seq)].sort((a, b) => a - b),
    );

    const again = await call<{ snapshot: SessionSnapshot }>(connection, 'session.subscribe', {
      sessionId,
    });
    assert.equal(again.snapshot.messages.length, 2);

    const tools = await call<{ tools: Array<{ name: string }> }>(connection, 'tools.list', {
      sessionId,
    });
    assert.deepEqual(tools.tools.map((tool) => tool.name), ['echo']);

    const command = await call<{ content?: string }>(connection, 'command.invoke', {
      sessionId,
      name: 'ping',
      args: '',
    });
    assert.equal(command.content, 'pong');

    await call(connection, 'session.unsubscribe', { sessionId });
    await call(connection, 'turn.submit', { sessionId, input: 'second' });
    await waitFor(
      () => fixture.events.filter((event) => event.type === 'turn.finished').length === 2,
      1_000,
      '第二次 turn',
    );
    assert.equal(peerEvents(peer).filter((event) => event.type === 'turn.finished').length, 1);
  } finally {
    await fixture.close();
  }
});

test('turn.cancel 中止当前 turn 并推送 aborted', async () => {
  const script = createScriptedProvider([{ hang: true }]);
  const fixture = await createFixture(script.provider);
  try {
    const { connection, peer } = await connect(fixture.server);
    const { sessionId } = await call<{ sessionId: string }>(connection, 'session.create', {});
    await call(connection, 'session.subscribe', { sessionId });
    const { turnId } = await call<{ turnId: string }>(connection, 'turn.submit', {
      sessionId,
      input: 'hang',
    });
    await waitFor(
      () => peerEvents(peer).some((event) => event.type === 'turn.started'),
      1_000,
      'turn.started',
    );

    await call(connection, 'turn.cancel', { turnId });
    await waitFor(
      () =>
        peerEvents(peer).some(
          (event) => event.type === 'turn.finished' && event.reason === 'aborted',
        ),
      1_000,
      'turn.finished aborted',
    );
  } finally {
    await fixture.close();
  }
});

test('审批广播给多个客户端，首响获胜，其余收到 cancelled', async () => {
  const script = createScriptedProvider([
    { toolCalls: [{ id: 'c1', name: 'echo', input: { value: 'x' } }] },
    { text: 'done' },
  ]);
  const fixture = await createFixture(script.provider);
  try {
    const first = await connect(fixture.server, ['admin', 'approval']);
    const second = await connect(fixture.server, ['approval']);
    const { sessionId } = await call<{ sessionId: string }>(first.connection, 'session.create', {});
    await call(first.connection, 'session.subscribe', { sessionId });
    await call(second.connection, 'session.subscribe', { sessionId });

    await call(first.connection, 'turn.submit', { sessionId, input: 'go' });
    await waitFor(
      () =>
        first.peer.requestsOf('approval.request').length > 0 &&
        second.peer.requestsOf('approval.request').length > 0,
      1_000,
      '审批请求',
    );
    second.peer.respond('approval.request', { allowed: true, scope: 'once' });

    await waitFor(
      () => fixture.events.some((event) => event.type === 'turn.finished'),
      1_000,
      'turn.finished',
    );
    assert.ok(first.peer.notifications.some((message) => message.method === 'approval.cancelled'));
    assert.equal(
      second.peer.notifications.some((message) => message.method === 'approval.cancelled'),
      false,
    );
    const completed = fixture.events.find((event) => event.type === 'tool.completed');
    assert.equal(completed?.type === 'tool.completed' ? completed.isError : true, false);
  } finally {
    await fixture.close();
  }
});

test('没有 approval 客户端时按拒绝处理，turn 继续', async () => {
  const script = createScriptedProvider([
    { toolCalls: [{ id: 'c1', name: 'echo', input: { value: 'x' } }] },
    { text: 'done' },
  ]);
  const fixture = await createFixture(script.provider);
  try {
    const { connection } = await connect(fixture.server, ['admin']);
    const { sessionId } = await call<{ sessionId: string }>(connection, 'session.create', {});
    await call(connection, 'session.subscribe', { sessionId });
    await call(connection, 'turn.submit', { sessionId, input: 'go' });

    await waitFor(
      () => fixture.events.some((event) => event.type === 'turn.finished'),
      1_000,
      'turn.finished',
    );
    const completed = fixture.events.find((event) => event.type === 'tool.completed');
    assert.equal(completed?.type === 'tool.completed' ? completed.isError : false, true);
    assert.match(
      completed?.type === 'tool.completed' ? completed.content : '',
      /没有可用的审批客户端/,
    );
  } finally {
    await fixture.close();
  }
});

test('重连/后订阅客户端能从快照拿到 pendingApproval 并响应', async () => {
  const script = createScriptedProvider([
    { toolCalls: [{ id: 'c1', name: 'echo', input: { value: 'x' } }] },
    { text: 'done' },
  ]);
  const fixture = await createFixture(script.provider);
  try {
    const first = await connect(fixture.server, ['approval']);
    const { sessionId } = await call<{ sessionId: string }>(first.connection, 'session.create', {});
    await call(first.connection, 'session.subscribe', { sessionId });
    await call(first.connection, 'turn.submit', { sessionId, input: 'go' });
    await waitFor(
      () => first.peer.requestsOf('approval.request').length > 0,
      1_000,
      '第一个审批请求',
    );

    const second = await connect(fixture.server, ['approval']);
    const subscribed = await call<{ snapshot: SessionSnapshot }>(
      second.connection,
      'session.subscribe',
      { sessionId },
    );
    assert.ok(subscribed.snapshot.pendingApproval);
    assert.equal(subscribed.snapshot.pendingApproval?.callId, 'c1');
    assert.equal(second.peer.requestsOf('approval.request').length, 1);

    second.peer.respond('approval.request', { allowed: true, scope: 'once' });
    await waitFor(
      () => fixture.events.some((event) => event.type === 'turn.finished'),
      1_000,
      'turn.finished',
    );
  } finally {
    await fixture.close();
  }
});

test('审批客户端全部断开时拒绝，turn 继续', async () => {
  const script = createScriptedProvider([
    { toolCalls: [{ id: 'c1', name: 'echo', input: { value: 'x' } }] },
    { text: 'done' },
  ]);
  const fixture = await createFixture(script.provider);
  try {
    const first = await connect(fixture.server, ['approval']);
    const { sessionId } = await call<{ sessionId: string }>(first.connection, 'session.create', {});
    await call(first.connection, 'session.subscribe', { sessionId });
    await call(first.connection, 'turn.submit', { sessionId, input: 'go' });
    await waitFor(
      () => first.peer.requestsOf('approval.request').length > 0,
      1_000,
      '审批请求',
    );

    first.connection.close();
    await waitFor(
      () => fixture.events.some((event) => event.type === 'turn.finished'),
      1_000,
      'turn.finished',
    );
    const completed = fixture.events.find((event) => event.type === 'tool.completed');
    assert.equal(completed?.type === 'tool.completed' ? completed.isError : false, true);
    assert.match(
      completed?.type === 'tool.completed' ? completed.content : '',
      /审批客户端已断开/,
    );
  } finally {
    await fixture.close();
  }
});

interface Fixture {
  host: Host;
  server: ProtocolServer;
  events: HarnessEvent[];
  close(): Promise<void>;
}

async function createFixture(provider: Parameters<typeof providerPlugin>[1]): Promise<Fixture> {
  const commandPlugin: Plugin = makePlugin('demo', (ctx) => {
    ctx.registerCommand({
      name: 'ping',
      description: '测试命令',
      async run() {
        return { content: 'pong' };
      },
    });
  });
  const host = await createHost({
    config: {
      model: 'scripted/model',
      cwd: '/work',
      dataDir: '/tmp/once-protocol-sessions',
    },
    configFiles: false,
    plugins: [
      providerPlugin('prov', provider),
      toolsPlugin('tools', [testTool({ name: 'echo' })]),
      commandPlugin,
    ],
  });
  const server = createProtocolServer(host, { serverVersion: 'test' });
  const events: HarnessEvent[] = [];
  host.harness.subscribe((event) => events.push(event));
  return {
    host,
    server,
    events,
    async close() {
      server.close();
      await host.close();
    },
  };
}

async function connect(
  server: ProtocolServer,
  capabilities: string[] = ['admin', 'approval'],
): Promise<{ connection: ProtocolConnection; peer: TestPeer }> {
  const connection = server.createConnection();
  const peer = new TestPeer();
  connection.attachPeer(peer);
  const response = await connection.handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: 1,
      client: { name: 'test', capabilities },
    },
  });
  assert.ok(response && 'result' in response);
  return { connection, peer };
}

let nextId = 100;
async function call<T = unknown>(
  connection: ProtocolConnection,
  method: string,
  params: unknown,
): Promise<T> {
  const response = await connection.handle({ jsonrpc: '2.0', id: nextId++, method, params });
  assert.ok(response && 'result' in response, `${method} 应成功`);
  return response.result as T;
}

interface PendingRequest {
  method: string;
  params: unknown;
  resolve(value: unknown): void;
  reject(error: unknown): void;
  settled: boolean;
}

class TestPeer implements ProtocolPeer {
  readonly notifications: JsonRpcNotification[] = [];
  readonly requests: PendingRequest[] = [];

  send(message: JsonRpcNotification): void {
    this.notifications.push(message);
  }

  request(method: string, params: unknown, options?: PeerRequestOptions): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      let settled = false;
      const entry: PendingRequest = {
        method,
        params,
        resolve: (value) => {
          settled = true;
          entry.settled = true;
          resolve(value);
        },
        reject: (error) => {
          settled = true;
          entry.settled = true;
          reject(error);
        },
        settled: false,
      };
      this.requests.push(entry);
      if (options?.signal) {
        options.signal.addEventListener(
          'abort',
          () => {
            if (!settled) entry.reject(new Error('aborted'));
          },
          { once: true },
        );
      }
    });
  }

  requestsOf(method: string): PendingRequest[] {
    return this.requests.filter((request) => request.method === method);
  }

  respond(method: string, value: unknown): void {
    const request = this.requests.find((item) => item.method === method && !item.settled);
    assert.ok(request, `缺少待响应的 ${method}`);
    request.resolve(value);
  }
}

function peerEvents(peer: TestPeer): HarnessEvent[] {
  return peer.notifications
    .filter((message) => message.method === 'event')
    .map((message) => message.params as HarnessEvent);
}
