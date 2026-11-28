import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessEvent, Plugin } from '@once/kernel';
import { createHost, type Host } from '@once/host';
import {
  EndpointInUseError,
  ProtocolClient,
  createWsServer,
  readHostEndpoint,
  type PluginListResult,
  type WsServer,
} from '@once/protocol';
import {
  createScriptedProvider,
  providerPlugin,
  testTool,
  waitFor,
} from '../../kernel/test/helpers.ts';

const toolsPlugin: Plugin = {
  id: 'tools',
  setup(ctx) {
    ctx.registerTool(testTool({ name: 'echo' }));
  },
};

test('WS 服务写入 endpoint，客户端 initialize 后可调用 plugin.*', async () => {
  await withRoot(async (root) => {
    const { host, server, close } = await start(root);
    try {
      const endpoint = await readHostEndpoint(server.endpointPath);
      assert.ok(endpoint);
      assert.equal(endpoint.url, server.url);
      assert.equal(endpoint.token, server.token);
      assert.equal(endpoint.pid, process.pid);
      if (process.platform !== 'win32') {
        const info = await stat(server.endpointPath);
        assert.equal(info.mode & 0o777, 0o600);
      }

      const client = await ProtocolClient.connect(server.url, {
        token: server.token,
        client: { name: 'test', capabilities: ['admin'] },
      });
      try {
        assert.equal(client.initialized?.protocolVersion, 1);
        assert.equal(client.initialized?.server.name, 'once-harness');
        assert.deepEqual(
          client.initialized?.plugins.map((plugin) => [plugin.id, plugin.state]),
          [['tools', 'active']],
        );

        const disabled = await client.request<{ state: string }>('plugin.disable', {
          id: 'tools',
        });
        assert.equal(disabled.state, 'unloaded');
        const list = await client.request<PluginListResult>('plugin.list', {});
        assert.equal(list.plugins[0]?.state, 'unloaded');
        assert.deepEqual(list.capabilities.tools, []);

        const enabled = await client.request<{ state: string }>('plugin.enable', {
          id: 'tools',
        });
        assert.equal(enabled.state, 'active');
      } finally {
        await client.close();
      }

      await close();
      assert.equal(await readHostEndpoint(server.endpointPath), undefined);
    } finally {
      await close();
    }
  });
});

test('错误 token 与缺失 token 在握手中被拒绝', async () => {
  await withRoot(async (root) => {
    const { server, close } = await start(root);
    try {
      await assert.rejects(
        ProtocolClient.connect(server.url, { token: 'wrong' }),
        /401|Unexpected server response/,
      );
      await assert.rejects(ProtocolClient.connect(server.url), /401|Unexpected server response/);
    } finally {
      await close();
    }
  });
});

test('Origin 策略：本机允许，外部来源拒绝', async () => {
  await withRoot(async (root) => {
    const { server, close } = await start(root);
    try {
      const allowed = await ProtocolClient.connect(server.url, {
        token: server.token,
        origin: 'http://localhost:5173',
        client: { name: 'browser', capabilities: [] },
      });
      await allowed.close();

      await assert.rejects(
        ProtocolClient.connect(server.url, {
          token: server.token,
          origin: 'https://evil.example',
        }),
        /403|Unexpected server response/,
      );
    } finally {
      await close();
    }
  });
});

test('plugins.changed 通过 WS 通知已初始化的客户端', async () => {
  await withRoot(async (root) => {
    const { host, server, close } = await start(root);
    const client = await ProtocolClient.connect(server.url, {
      token: server.token,
      client: { name: 'test', capabilities: ['admin'] },
    });
    const notifications: Array<{ method: string; params?: unknown }> = [];
    const unsubscribe = client.onNotification((message) => notifications.push(message));
    try {
      await host.disablePlugin('tools');
      await waitFor(
        () =>
          notifications.some(
            (message) =>
              message.method === 'plugins.changed' &&
              (message.params as { state?: string }).state === 'unloaded',
          ),
        1_000,
        'plugins.changed 通知',
      );
    } finally {
      unsubscribe();
      await client.close();
      await close();
    }
  });
});

test('WS 审批：服务端 approval.request 由客户端响应后 turn 继续', async () => {
  await withRoot(async (root) => {
    const script = createScriptedProvider([
      { toolCalls: [{ id: 'c1', name: 'echo', input: { value: 'x' } }] },
      { text: 'done' },
    ]);
    const host = await createHost({
      config: { model: 'scripted/model', cwd: '/work', dataDir: root },
      configFiles: false,
      plugins: [providerPlugin('prov', script.provider), toolsPlugin],
    });
    const server = await createWsServer({
      host,
      dataDir: root,
      port: 0,
      serverVersion: 'test',
    });
    const client = await ProtocolClient.connect(server.url, {
      token: server.token,
      client: { name: 'test', capabilities: ['admin', 'approval'] },
    });
    const events: HarnessEvent[] = [];
    let approvals = 0;
    client.onNotification((message) => {
      if (message.method === 'event') events.push(message.params as HarnessEvent);
    });
    client.onRequest((request) => {
      if (request.method !== 'approval.request') throw new Error(`意外请求: ${request.method}`);
      approvals++;
      return { allowed: true, scope: 'once' };
    });
    try {
      const { sessionId } = await client.request<{ sessionId: string }>('session.create', {});
      await client.request('session.subscribe', { sessionId });
      await client.request('turn.submit', { sessionId, input: 'go' });
      await waitFor(
        () => events.some((event) => event.type === 'turn.finished'),
        1_000,
        'turn.finished',
      );
      assert.equal(approvals, 1);
      const completed = events.find((event) => event.type === 'tool.completed');
      assert.equal(completed?.type === 'tool.completed' ? completed.isError : true, false);
    } finally {
      await client.close();
      await server.close();
      await host.close();
    }
  });
});

test('同一数据目录已有存活宿主时拒绝启动第二个', async () => {
  await withRoot(async (root) => {
    const { server, close } = await start(root);
    try {
      const otherHost = await createHost({
        config: { model: 'scripted/model', cwd: '/work', dataDir: root },
        configFiles: false,
      });
      try {
        await assert.rejects(
          createWsServer({ host: otherHost, dataDir: root, port: 0 }),
          (err: unknown) => err instanceof EndpointInUseError,
        );
      } finally {
        await otherHost.close();
      }
    } finally {
      await close();
    }
  });
});

interface Started {
  host: Host;
  server: WsServer;
  close(): Promise<void>;
}

async function start(root: string): Promise<Started> {
  const host = await createHost({
    config: { model: 'scripted/model', cwd: '/work', dataDir: root },
    configFiles: false,
    plugins: [toolsPlugin],
  });
  const server = await createWsServer({
    host,
    dataDir: root,
    port: 0,
    serverVersion: 'test',
  });
  let closed = false;
  return {
    host,
    server,
    async close() {
      if (closed) return;
      closed = true;
      await server.close();
      await host.close();
    },
  };
}

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'once-protocol-transport-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
