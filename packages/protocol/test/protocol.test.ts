import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from '@once/kernel';
import { createHost, PluginInstaller, type Host, type NpmRunner } from '@once/host';
import {
  createProtocolServer,
  JsonRpcErrorCode,
  type InitializeResult,
  type JsonRpcNotification,
  type JsonRpcResponse,
  type ModelsListResult,
  type PluginActionResult,
  type PluginListResult,
  type ProtocolConnection,
  type SubscribeResult,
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

const providerPlugin: Plugin = {
  id: 'provider',
  setup(ctx) {
    ctx.registerProvider({
      id: 'prov',
      listModels: () => [
        { id: 'm1', contextWindow: 1_000, supportsTools: true },
        { id: 'm2', contextWindow: 2_000, supportsTools: true },
      ],
      isConfigured: () => true,
      async *stream() {
        yield { type: 'finish' as const, reason: 'stop' as const };
      },
    });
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

test('models.list 不需要 admin，session.create / setModel 可切换会话模型', async () => {
  const host = await createHost({
    config,
    configFiles: false,
    plugins: [toolsPlugin, providerPlugin],
  });
  const server = createProtocolServer(host, { serverVersion: 'test' });
  const connection = server.createConnection();
  try {
    await connection.handle(request('initialize', 1, { protocolVersion: 1 }));
    const catalog = resultOf<ModelsListResult>(
      await connection.handle(request('models.list', 2, {})),
    );
    assert.deepEqual(
      catalog.providers.map((provider) => [provider.provider, provider.configured]),
      [['prov', true]],
    );
    assert.deepEqual(catalog.providers[0]?.models.map((model) => model.id), ['m1', 'm2']);
    assert.equal(catalog.defaultModel, 'scripted/model');

    const created = resultOf<{ sessionId: string }>(
      await connection.handle(request('session.create', 3, { model: 'prov/m1' })),
    );
    const subscribed = resultOf<SubscribeResult>(
      await connection.handle(request('session.subscribe', 4, { sessionId: created.sessionId })),
    );
    assert.equal(subscribed.model, 'prov/m1');

    const changed = resultOf<{ model: string }>(
      await connection.handle(
        request('session.setModel', 5, { sessionId: created.sessionId, model: 'prov/m2' }),
      ),
    );
    assert.equal(changed.model, 'prov/m2');
    const again = resultOf<SubscribeResult>(
      await connection.handle(request('session.subscribe', 6, { sessionId: created.sessionId })),
    );
    assert.equal(again.model, 'prov/m2');

    expectError(
      await connection.handle(request('session.create', 7, { model: '' })),
      JsonRpcErrorCode.invalidParams,
    );
    expectError(
      await connection.handle(request('session.setModel', 8, { sessionId: 'missing', model: 'x' })),
      JsonRpcErrorCode.invalidParams,
    );
  } finally {
    server.close();
    await host.close();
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
    assert.deepEqual(reloaded.plugin, {
      id: 'tools',
      state: 'active',
      source: 'inline',
      builtin: true,
    });

    const missing = await connection.handle(request('plugin.disable', 5, { id: 'missing' }));
    const error = expectError(missing, JsonRpcErrorCode.pluginError);
    assert.deepEqual(error.data, { code: 'unknown_plugin' });
  } finally {
    await close();
  }
});

test('非法安装说明符/内置插件删除报错，config.set 更新模型与插件配置', async () => {
  const { connection, close } = await fixture();
  try {
    await initializeAdmin(connection);

    const install = await connection.handle(request('plugin.install', 2, { spec: '../evil' }));
    assert.deepEqual(expectError(install, JsonRpcErrorCode.hostError).data, {
      code: 'install_error',
    });
    const remove = await connection.handle(request('plugin.remove', 3, { id: 'tools' }));
    assert.deepEqual(expectError(remove, JsonRpcErrorCode.hostError).data, {
      code: 'plugin_builtin',
    });

    const model = resultOf<{ requiresReload: string[] }>(
      await connection.handle(request('config.set', 4, { key: 'model', value: 'scripted/other' })),
    );
    assert.deepEqual(model, { requiresReload: [] });
    const pluginConfig = resultOf<{ requiresReload: string[] }>(
      await connection.handle(
        request('config.set', 5, { key: 'pluginsConfig.tools', value: { mode: 'allow' } }),
      ),
    );
    assert.deepEqual(pluginConfig, { requiresReload: ['tools'] });
    expectError(
      await connection.handle(request('config.set', 6, { key: 'unknown', value: 1 })),
      JsonRpcErrorCode.hostError,
    );

    const got = resultOf<{ config: { model: string; pluginsConfig: Record<string, unknown> } }>(
      await connection.handle(request('config.get', 7, {})),
    );
    assert.equal(got.config.model, 'scripted/other');
    assert.deepEqual(got.config.pluginsConfig['tools'], { mode: 'allow' });
  } finally {
    await close();
  }
});

test('config.get 对疑似凭据字段脱敏', async () => {
  const host = await createHost({
    config: {
      model: 'scripted/model',
      cwd: '/work',
      dataDir: '/tmp/once-protocol-redact',
      pluginsConfig: {
        tools: {
          apiKey: 'sk-secret-value',
          token: 'tok-value',
          baseUrl: 'https://example.test',
          nested: { password: 'pw-value', ok: 1, maxInputTokens: 60000 },
        },
      },
    },
    configFiles: false,
    plugins: [toolsPlugin],
  });
  const server = createProtocolServer(host, { serverVersion: 'test' });
  const connection = server.createConnection();
  try {
    await initializeAdmin(connection);
    const got = resultOf<{ config: { pluginsConfig: Record<string, Record<string, unknown>> } }>(
      await connection.handle(request('config.get', 2, {})),
    );
    const tools = got.config.pluginsConfig['tools'] ?? {};
    assert.equal(tools['apiKey'], '[redacted]');
    assert.equal(tools['token'], '[redacted]');
    assert.equal(tools['baseUrl'], 'https://example.test');
    const nested = tools['nested'] as Record<string, unknown>;
    assert.equal(nested['password'], '[redacted]');
    assert.equal(nested['ok'], 1);
    assert.equal(nested['maxInputTokens'], 60000);
    assert.ok(!JSON.stringify(got).includes('sk-secret-value'));
    assert.ok(!JSON.stringify(got).includes('pw-value'));
  } finally {
    server.close();
    await host.close();
  }
});

test('plugin.install / remove 经协议安装并删除用户插件', async () => {
  const root = await mkdtemp(join(tmpdir(), 'once-protocol-install-'));
  const calls: string[][] = [];
  const host = await createHost({
    config: { model: 'scripted/model', cwd: '/work', dataDir: root },
    configFiles: false,
    plugins: [toolsPlugin],
    npmRunner: fakeNpm(calls),
  });
  const server = createProtocolServer(host, { serverVersion: 'test' });
  const connection = server.createConnection();
  try {
    await initializeAdmin(connection);
    const installed = resultOf<{
      id: string;
      version: string;
      state: string;
      plugin: { builtin: boolean };
    }>(await connection.handle(request('plugin.install', 2, { spec: 'fixture-plugin@1.0.0' })));
    assert.equal(installed.id, 'fixture-plugin');
    assert.equal(installed.version, '1.0.0');
    assert.equal(installed.state, 'active');
    assert.equal(installed.plugin.builtin, false);

    const list = resultOf<PluginListResult>(
      await connection.handle(request('plugin.list', 3, {})),
    );
    assert.equal(
      list.plugins.find((plugin) => plugin.id === 'fixture-plugin')?.builtin,
      false,
    );

    await connection.handle(request('plugin.remove', 4, { id: 'fixture-plugin' }));
    const after = resultOf<PluginListResult>(
      await connection.handle(request('plugin.list', 5, {})),
    );
    assert.equal(after.plugins.some((plugin) => plugin.id === 'fixture-plugin'), false);
  } finally {
    await connection.close();
    server.close();
    await host.close();
    await rm(root, { recursive: true, force: true });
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
      await connection.handle(request('unknown.method', 2, {})),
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

function fakeNpm(calls: string[][]): NpmRunner {
  return async (args, cwd) => {
    calls.push([...args]);
    const verb = args[0];
    const spec = args[1];
    if (!verb || !spec) return;
    if (verb === 'install') {
      const name = PluginInstaller.parsePackageName(spec);
      const dir = join(cwd, 'node_modules', name);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name,
          version: '1.0.0',
          type: 'module',
          main: './index.js',
          harness: { apiVersion: 1, main: './index.js' },
        }),
      );
      await writeFile(
        join(dir, 'index.js'),
        `export default {
  id: 'fixture-plugin',
  setup(ctx) {
    ctx.registerTool({
      name: 'fixture_tool',
      description: 'fixture',
      inputSchema: { type: 'object' },
      annotations: { readOnly: true },
      async execute() { return { content: 'ok' }; },
    });
  },
};
`,
      );
      await writeFile(join(cwd, 'package-lock.json'), '{}\n');
    }
    if (verb === 'uninstall') {
      await rm(join(cwd, 'node_modules', spec), { recursive: true, force: true });
    }
  };
}
