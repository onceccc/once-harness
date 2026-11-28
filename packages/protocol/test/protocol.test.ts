import test from 'node:test';
import assert from 'node:assert/strict';
import type { Plugin } from '@once/kernel';
import { createHost, type Host } from '@once/host';
import {
  createProtocolServer,
  JsonRpcErrorCode,
  type InitializeResult,
  type JsonRpcNotification,
  type JsonRpcResponse,
  type PluginActionResult,
  type PluginListResult,
  type ProtocolConnection,
} from '@once/protocol';
import { testTool } from '../../kernel/test/helpers.ts';

const config = {
  model: 'scripted/model',
  cwd: '/work',
  dataDir: '/tmp/once-protocol-test',
};

const toolsPlugin: Plugin = {
  id: 'tools',
  setup(ctx) {
    ctx.registerTool(testTool({ name: 'echo' }));
  },
};

test('initialize 返回版本、服务端信息、插件与能力快照', async () => {
  const { host, connection, close } = await fixture();
  try {
    const response = await connection.handle(request('initialize', 1, {
      protocolVersion: 1,
      client: { name: 'test', capabilities: ['admin'] },
    }));
    const result = resultOf<InitializeResult>(response);
    assert.equal(result.protocolVersion, 1);
    assert.equal(result.server.name, 'once-harness');
    assert.equal(result.server.version, 'test');
    assert.deepEqual(result.plugins.map((plugin) => [plugin.id, plugin.state]), [['tools', 'active']]);
    assert.deepEqual(result.capabilities.tools, ['echo']);
    assert.equal(connection.isInitialized, true);
    assert.equal(connection.hasCapability('admin'), true);
  } finally {
    await close();
  }
});

test('initialize 之前调用其它方法被拒绝；版本不匹配保持未初始化', async () => {
  const { connection, close } = await fixture();
  try {
    const before = await connection.handle(request('plugin.list', 1, {}));
    expectError(before, JsonRpcErrorCode.notInitialized);

    const mismatch = await connection.handle(request('initialize', 2, { protocolVersion: 99 }));
    const error = expectError(mismatch, JsonRpcErrorCode.versionMismatch);
    assert.deepEqual(error.data, { expected: 1, received: 99 });
    assert.equal(connection.isInitialized, false);

    resultOf(await connection.handle(request('initialize', 3, { protocolVersion: 1 })));
    expectError(
      await connection.handle(request('initialize', 4, { protocolVersion: 1 })),
      JsonRpcErrorCode.alreadyInitialized,
    );
  } finally {
    await close();
  }
});

test('admin 能力门禁：plugin.list 可用，插件管理不可用', async () => {
  const { connection, close } = await fixture();
  try {
    await connection.handle(request('initialize', 1, {
      protocolVersion: 1,
      client: { name: 'readonly' },
    }));
    const list = resultOf<PluginListResult>(await connection.handle(request('plugin.list', 2, {})));
    assert.deepEqual(list.plugins.map((plugin) => plugin.id), ['tools']);

    const denied = await connection.handle(request('plugin.disable', 3, { id: 'tools' }));
    const error = expectError(denied, JsonRpcErrorCode.adminRequired);
    assert.deepEqual(error.data, { code: 'admin_required' });
    assert.equal(
      resultOf<PluginListResult>(await connection.handle(request('plugin.list', 4, {})))
        .plugins[0]?.state,
      'active',
    );
  } finally {
    await close();
  }
});

test('plugin.disable / enable / reload 走宿主生命周期并返回状态与能力', async () => {
  const { connection, close } = await fixture();
  try {
    await initializeAdmin(connection);

    const disabled = resultOf<PluginActionResult>(
      await connection.handle(request('plugin.disable', 2, { id: 'tools' })),
    );
    assert.equal(disabled.state, 'unloaded');
    assert.deepEqual(disabled.capabilities.tools, []);

    const enabled = resultOf<PluginActionResult>(
      await connection.handle(request('plugin.enable', 3, { id: 'tools' })),
    );
    assert.equal(enabled.state, 'active');
    assert.deepEqual(enabled.capabilities.tools, ['echo']);

    const reloaded = resultOf<PluginActionResult>(
      await connection.handle(request('plugin.reload', 4, { id: 'tools' })),
    );
    assert.equal(reloaded.state, 'active');
    assert.deepEqual(reloaded.plugin, { id: 'tools', state: 'active', source: 'inline' });

    const missing = await connection.handle(request('plugin.disable', 5, { id: 'missing' }));
    const error = expectError(missing, JsonRpcErrorCode.pluginError);
    assert.deepEqual(error.data, { code: 'unknown_plugin' });
  } finally {
    await close();
  }
});

test('install / remove / config.set 返回结构化未支持错误，config.get 可用', async () => {
  const { connection, close } = await fixture();
  try {
    await initializeAdmin(connection);

    const install = await connection.handle(request('plugin.install', 2, { spec: 'x' }));
    assert.deepEqual(expectError(install, JsonRpcErrorCode.unsupported).data, {
      code: 'install_not_supported',
    });
    const remove = await connection.handle(request('plugin.remove', 3, { id: 'tools' }));
    assert.deepEqual(expectError(remove, JsonRpcErrorCode.unsupported).data, {
      code: 'remove_not_supported',
    });
    const set = await connection.handle(request('config.set', 4, { key: 'model', value: 'x' }));
    assert.deepEqual(expectError(set, JsonRpcErrorCode.unsupported).data, {
      code: 'config_write_not_supported',
    });

    const got = resultOf<{ config: { model: string } }>(
      await connection.handle(request('config.get', 5, {})),
    );
    assert.equal(got.config.model, 'scripted/model');
  } finally {
    await close();
  }
});

test('plugins.changed 以 JSON-RPC 通知推送', async () => {
  const notifications: JsonRpcNotification[] = [];
  const { host, server, close } = await fixture();
  const unsubscribe = server.subscribeNotifications((message) => notifications.push(message));
  try {
    await host.disablePlugin('tools');
    const changed = notifications.filter((message) => message.method === 'plugins.changed');
    assert.deepEqual(
      changed.map((message) => (message.params as { state: string }).state),
      ['draining', 'unloaded'],
    );
    const last = changed.at(-1)?.params as { id: string; tools: string[] };
    assert.equal(last.id, 'tools');
    assert.deepEqual(last.tools, []);
  } finally {
    unsubscribe();
    await close();
  }
});

test('非法信封、未知方法与通知的处理', async () => {
  const { connection, close } = await fixture();
  try {
    expectError(await connection.handle('not-an-object'), JsonRpcErrorCode.invalidRequest);
    expectError(
      await connection.handle({ jsonrpc: '2.0', id: 1 }),
      JsonRpcErrorCode.invalidRequest,
    );

    await initializeAdmin(connection);
    expectError(
      await connection.handle(request('session.create', 2, {})),
      JsonRpcErrorCode.methodNotFound,
    );

    const notificationResponse = await connection.handle({
      jsonrpc: '2.0',
      method: 'plugin.list',
      params: {},
    });
    assert.equal(notificationResponse, undefined);
  } finally {
    await close();
  }
});

interface Fixture {
  host: Host;
  server: ReturnType<typeof createProtocolServer>;
  connection: ProtocolConnection;
  close(): Promise<void>;
}

async function fixture(): Promise<Fixture> {
  const host = await createHost({
    config,
    configFiles: false,
    plugins: [toolsPlugin],
  });
  const server = createProtocolServer(host, { serverVersion: 'test' });
  return {
    host,
    server,
    connection: server.createConnection(),
    async close() {
      server.close();
      await host.close();
    },
  };
}

function request(method: string, id: number, params?: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) };
}

async function initializeAdmin(connection: ProtocolConnection): Promise<void> {
  await connection.handle(
    request('initialize', 1, {
      protocolVersion: 1,
      client: { name: 'admin', capabilities: ['admin'] },
    }),
  );
}

function resultOf<T>(response: JsonRpcResponse | undefined): T {
  assert.ok(response && 'result' in response, '期望成功响应');
  return response.result as T;
}

function expectError(
  response: JsonRpcResponse | undefined,
  code: number,
): { code: number; message: string; data?: unknown } {
  assert.ok(response && 'error' in response, '期望错误响应');
  assert.equal(response.error.code, code);
  return response.error;
}
