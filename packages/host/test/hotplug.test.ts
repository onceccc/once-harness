import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type HarnessEvent, type Plugin, type SessionStore } from '@once/kernel';
import { createHost, PluginLifecycleError } from '@once/host';
import {
  createScriptedProvider,
  providerPlugin,
  testTool,
  toolsPlugin,
  waitFor,
} from '../../kernel/test/helpers.ts';

const baseConfig = {
  model: 'scripted/model',
  cwd: '/work',
  dataDir: '/tmp/once-hotplug-test',
};

test('disable 卸载插件，enable 重新 setup 并恢复能力', async () => {
  let setups = 0;
  const plugin: Plugin = {
    id: 'tools',
    setup(ctx) {
      setups++;
      ctx.registerTool(testTool({ name: 'echo' }));
    },
  };
  const events: HarnessEvent[] = [];
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [plugin],
    onEvent: (event) => events.push(event),
  });
  assert.equal(host.harness.registry.resolveTool('echo')?.name, 'echo');

  const disabled = await host.disablePlugin('tools');
  assert.equal(disabled.state, 'unloaded');
  assert.equal(host.harness.registry.resolveTool('echo'), undefined);
  assert.equal(host.activePluginIds().includes('tools'), false);

  const enabled = await host.enablePlugin('tools');
  assert.equal(enabled.state, 'active');
  assert.equal(setups, 2);
  assert.equal(host.harness.registry.resolveTool('echo')?.name, 'echo');

  const changed = events
    .filter(
      (event): event is Extract<HarnessEvent, { type: 'plugins.changed' }> =>
        event.type === 'plugins.changed' && event.id === 'tools',
    )
    .map((event) => event.state);
  assert.deepEqual(changed, ['active', 'draining', 'unloaded', 'active']);

  await host.close();
});

test('reload 重新执行 setup，下一轮使用新注册的能力', async () => {
  let setups = 0;
  const plugin: Plugin = {
    id: 'tools',
    setup(ctx) {
      setups++;
      ctx.registerTool(
        testTool({
          name: `echo_${setups}`,
          execute: async () => ({ content: `v${setups}` }),
        }),
      );
    },
  };
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [plugin],
  });

  const state = await host.reloadPlugin('tools');
  assert.equal(state.state, 'active');
  assert.equal(setups, 2);
  assert.deepEqual(
    host.harness.registry.listTools().map((tool) => tool.name),
    ['echo_2'],
  );

  await host.close();
});

test('活跃 turn 中 reload 默认拒绝，force 中止 turn 后重载', async () => {
  const script = createScriptedProvider([{ hang: true }, { text: '完成' }]);
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [providerPlugin('prov', script.provider)],
  });
  const session = await host.createSession();

  const running = session.run('hello');
  await waitFor(
    () => host.harness.operations.count('prov', ['provider']) === 1,
    1_000,
    'Provider 在途',
  );

  await assert.rejects(
    host.reloadPlugin('prov'),
    (err: unknown) => err instanceof PluginLifecycleError && err.code === 'plugin_busy',
  );

  const state = await host.reloadPlugin('prov', { force: true });
  assert.equal(state.state, 'active');
  const result = await running;
  assert.equal(result.reason, 'aborted');
  assert.equal(host.harness.activeTurnIds().length, 0);

  await host.close();
});

test('reload 通过入口 mtime 刷新 ESM 缓存', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'once-hot-plugin-'));
  try {
    await writePlugin(dir, 'v1');
    const host = await createHost({
      config: { ...baseConfig, plugins: [dir] },
      configFiles: false,
    });
    assert.equal(host.harness.registry.listTools()[0]?.description, 'v1');

    await writePlugin(dir, 'v2');
    const future = new Date(Date.now() + 2_000);
    await utimes(join(dir, 'entry.js'), future, future);

    const state = await host.reloadPlugin('hot');
    assert.equal(state.state, 'active');
    assert.equal(host.harness.registry.listTools()[0]?.description, 'v2');

    await host.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('store reload 无会话时重新 init，有会话时默认拒绝、force 可重载', async () => {
  let inits = 0;
  const store: SessionStore = {
    async init() {
      inits++;
    },
    async append() {},
    async load() {
      return [];
    },
    async list() {
      return [];
    },
  };
  const storePlugin: Plugin = {
    id: 'fake-store',
    setup(ctx) {
      ctx.registerStore(store);
    },
  };
  const host = await createHost({
    config: { ...baseConfig, store: 'fake-store' },
    configFiles: false,
    plugins: [storePlugin],
  });
  assert.equal(host.hasStore(), true);
  assert.equal(inits, 1);

  const reloaded = await host.reloadPlugin('fake-store');
  assert.equal(reloaded.state, 'active');
  assert.equal(host.hasStore(), true);
  assert.equal(inits, 2);

  await host.createSession({ id: 'sess-hot' });
  await assert.rejects(
    host.reloadPlugin('fake-store'),
    (err: unknown) => err instanceof PluginLifecycleError && err.code === 'store_in_use',
  );
  const forced = await host.reloadPlugin('fake-store', { force: true });
  assert.equal(forced.state, 'active');
  assert.equal(host.hasStore(), true);
  assert.equal(inits, 3);

  await host.close();
});

test('setConfig 更新模型与插件配置，reload 后新配置生效', async () => {
  const plugin: Plugin = {
    id: 'tools',
    setup(ctx) {
      ctx.registerTool(
        testTool({
          name: 'echo',
          description: String(ctx.config['label'] ?? 'none'),
        }),
      );
    },
  };
  const host = await createHost({
    config: {
      ...baseConfig,
      pluginsConfig: { tools: { label: 'v1' } },
    },
    configFiles: false,
    plugins: [plugin],
  });

  assert.equal(host.harness.registry.listTools()[0]?.description, 'v1');
  assert.deepEqual(host.setConfig('pluginsConfig.tools', { label: 'v2' }), {
    requiresReload: ['tools'],
  });
  await host.reloadPlugin('tools');
  assert.equal(host.harness.registry.listTools()[0]?.description, 'v2');

  assert.deepEqual(host.setConfig('model', 'mock/next'), { requiresReload: [] });
  const session = await host.createSession();
  assert.equal(session.view().model, 'mock/next');

  await host.close();
});

test('enable / reload 未知插件返回明确错误', async () => {
  const host = await createHost({ config: baseConfig, configFiles: false });
  await assert.rejects(
    host.enablePlugin('missing'),
    (err: unknown) => err instanceof PluginLifecycleError && err.code === 'unknown_plugin',
  );
  await assert.rejects(
    host.reloadPlugin('missing'),
    (err: unknown) => err instanceof PluginLifecycleError && err.code === 'unknown_plugin',
  );
  await host.close();
});

test('reload 后 setup 失败保持 failed，已有其他插件不受影响', async () => {
  let fail = false;
  const flaky: Plugin = {
    id: 'flaky',
    setup(ctx) {
      if (fail) throw new Error('reload boom');
      ctx.registerTool(testTool({ name: 'flaky_tool' }));
    },
  };
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [flaky, toolsPlugin('healthy', [testTool({ name: 'echo' })])],
  });

  fail = true;
  const state = await host.reloadPlugin('flaky');
  assert.equal(state.state, 'failed');
  assert.match(state.lastError ?? '', /reload boom/);
  assert.equal(host.harness.registry.resolveTool('flaky_tool'), undefined);
  assert.equal(host.harness.registry.resolveTool('echo')?.name, 'echo');

  await host.close();
});

async function writePlugin(dir: string, version: string): Promise<void> {
  const pkg = {
    name: 'fixture-hot-plugin',
    version: '0.0.0',
    type: 'module',
    main: './entry.js',
    harness: { apiVersion: 1, main: './entry.js' },
  };
  await writeFile(join(dir, 'package.json'), JSON.stringify(pkg));
  await writeFile(
    join(dir, 'entry.js'),
    `export default {
  id: 'hot',
  setup(ctx) {
    ctx.registerTool({
      name: 'hot_tool',
      description: ${JSON.stringify(version)},
      inputSchema: { type: 'object' },
      annotations: { readOnly: true },
      async execute() { return { content: ${JSON.stringify(version)} }; },
    });
  },
};
`,
  );
}
