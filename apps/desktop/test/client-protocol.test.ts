import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RendererProtocolClient,
  type SocketLike,
} from '@once/desktop/client';

class FakeSocket implements SocketLike {
  readyState = 0;
  readonly url: string;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, Set<(event: Event) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }

  open(): void {
    this.readyState = 1;
    this.emit('open');
  }

  message(value: unknown): void {
    this.emit('message', { data: JSON.stringify(value) } as unknown as Event);
  }

  private emit(type: string, event: Event = {} as Event): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function lastSent(socket: FakeSocket): Record<string, unknown> {
  const raw = socket.sent.at(-1);
  assert.ok(raw, '没有发送任何消息');
  return JSON.parse(raw) as Record<string, unknown>;
}

function initialized(): Record<string, unknown> {
  return {
    protocolVersion: 1,
    server: { name: 'once-harness', version: '0.0.0' },
    plugins: [{ id: '@once/plugin-store-jsonl', state: 'active', builtin: true }],
    capabilities: { tools: ['echo'], providers: ['mock'], commands: [] },
  };
}

async function connectClient(
  options: { timeoutMs?: number } = {},
): Promise<{ client: RendererProtocolClient; socket: FakeSocket; url: string }> {
  let socket: FakeSocket | undefined;
  let url = '';
  const connecting = RendererProtocolClient.connect('ws://127.0.0.1:1234', 'secret', {
    client: { name: 'test', capabilities: ['approval'] },
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    socketFactory: (target) => {
      url = target;
      socket = new FakeSocket(target);
      return socket;
    },
  });
  assert.ok(socket);
  socket.open();
  await flush();
  const initialize = lastSent(socket);
  assert.equal(initialize['method'], 'initialize');
  socket.message({ jsonrpc: '2.0', id: initialize['id'], result: initialized() });
  const client = await connecting;
  return { client, socket, url };
}

test('连接：token 走 query，initialize 后才可用', async () => {
  const { client, url } = await connectClient();
  assert.equal(url, 'ws://127.0.0.1:1234?token=secret');
  assert.equal(client.initialized?.protocolVersion, 1);
  assert.equal(client.initialized?.plugins[0]?.id, '@once/plugin-store-jsonl');
  client.close();
});

test('请求/响应与通知分发', async () => {
  const { client, socket } = await connectClient();
  const notifications: unknown[] = [];
  client.onNotification((message) => notifications.push(message.params));

  const pending = client.request<{ sessions: unknown[] }>('session.list', {});
  await flush();
  const request = lastSent(socket);
  assert.equal(request['method'], 'session.list');
  socket.message({ jsonrpc: '2.0', id: request['id'], result: { sessions: [] } });
  assert.deepEqual(await pending, { sessions: [] });

  socket.message({ jsonrpc: '2.0', method: 'event', params: { type: 'turn.started', sessionId: 's' } });
  assert.deepEqual(notifications, [{ type: 'turn.started', sessionId: 's' }]);
  client.close();
});

test('服务端请求（审批）由 handler 回包', async () => {
  const { client, socket } = await connectClient();
  client.onRequest((request) => {
    assert.equal(request.method, 'approval.request');
    return { allowed: true, scope: 'once' };
  });

  socket.message({
    jsonrpc: '2.0',
    id: 'srv-1',
    method: 'approval.request',
    params: { requestId: 'a1' },
  });
  await flush();
  const response = lastSent(socket);
  assert.equal(response['id'], 'srv-1');
  assert.deepEqual(response['result'], { allowed: true, scope: 'once' });
  client.close();
});

test('请求超时与连接关闭都会拒绝挂起请求', async () => {
  const { client } = await connectClient({ timeoutMs: 20 });
  await assert.rejects(client.request('tools.list', {}), /请求超时/);

  const pending = client.request('session.list', {});
  client.close();
  await assert.rejects(pending, /客户端已关闭/);
});

test('initialize 失败会拒绝连接', async () => {
  let socket: FakeSocket | undefined;
  const connecting = RendererProtocolClient.connect('ws://127.0.0.1:1', 't', {
    socketFactory: (target) => {
      socket = new FakeSocket(target);
      return socket;
    },
    timeoutMs: 200,
  });
  assert.ok(socket);
  socket.open();
  await flush();
  const initialize = lastSent(socket);
  socket.message({
    jsonrpc: '2.0',
    id: initialize['id'],
    error: { code: -32600, message: '协议版本不匹配' },
  });
  await assert.rejects(connecting, /协议版本不匹配/);
});

test('非法消息与未知方法不会崩溃', async () => {
  const { client, socket } = await connectClient();
  socket.message('not json');
  socket.message({ jsonrpc: '2.0', id: 'srv-2', method: 'unknown.request' });
  await flush();
  const response = lastSent(socket);
  assert.equal(response['id'], 'srv-2');
  assert.deepEqual(response['error'], { code: -32601, message: '客户端不支持 unknown.request' });
  client.close();
});

test('错误响应以 message 拒绝', async () => {
  const { client, socket } = await connectClient();
  const pending = client.request('session.resume', { sessionId: 'missing' });
  await flush();
  const request = lastSent(socket);
  socket.message({
    jsonrpc: '2.0',
    id: request['id'],
    error: { code: -32602, message: '未知会话: missing' },
  });
  await assert.rejects(pending, /未知会话/);
  client.close();
});
