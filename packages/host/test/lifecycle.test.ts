import test from 'node:test';
import assert from 'node:assert/strict';
import {
  type HarnessEvent,
  type Logger,
  type Plugin,
  type SessionStore,
  type Tool,
} from '@once/kernel';
import {
  createHost,
  HostError,
  PluginLifecycleError,
  type Host,
} from '@once/host';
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
  dataDir: '/tmp/once-lifecycle-test',
};

test('drain wait 等待在途工具完成并回灌结果，新调用立即不可见', async () => {
  let finished = false;
  const slow: Tool = testTool({
    name: 'slow',
    execute: async () => {
      await delay(30);
      finished = true;
      return { content: 'slow-ok' };
    },
  });
  const script = createScriptedProvider([
    { toolCalls: [{ id: 'c1', name: 'slow', input: { value: 'x' } }] },
    { text: '完成' },
  ]);
  const events: HarnessEvent[] = [];
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [providerPlugin('prov', script.provider), toolsPlugin('tools', [slow])],
    approve: async () => ({ allowed: true, scope: 'once' }),
    onEvent: (event) => events.push(event),
  });
  const session = await host.createSession();

  const running = session.run('go');
  await waitFor(() => host.harness.operations.count('tools', ['tool']) === 1, 1_000, '工具在途');

  const draining = host.drainPlugin('tools');
  assert.equal(host.harness.registry.resolveTool('slow'), undefined);
  assert.equal(stateOf(host, 'tools'), 'draining');

  const result = await running;
  assert.equal(result.reason, 'stop');
  assert.equal(finished, true);

  const state = await draining;
  assert.equal(state.state, 'unloaded');
  const toolMessage = session.view().messages.find((message) => message.role === 'tool');
  const block = toolMessage?.blocks[0];
  if (block?.type === 'tool_result') {
    assert.equal(block.isError, false);
    assert.equal(block.content, 'slow-ok');
  } else {
    assert.fail('缺少工具结果');
  }

  const changed = events.filter(
    (event): event is Extract<HarnessEvent, { type: 'plugins.changed' }> =>
      event.type === 'plugins.changed' && event.id === 'tools',
  );
  assert.deepEqual(changed.map((event) => event.state), ['active', 'draining', 'unloaded']);
  assert.deepEqual(changed.at(-1)?.tools, []);
  assert.equal(host.harness.registry.resolveTool('slow'), undefined);

  await host.close();
});

test('drain abort 中止在途工具，回灌 aborted 错误且 turn 继续', async () => {
  const script = createScriptedProvider([
    { toolCalls: [{ id: 'c1', name: 'slow', input: { value: 'x' } }] },
    { text: '继续' },
  ]);
  const slow: Tool = testTool({
    name: 'slow',
    execute: async (_input, ctx) => {
      await new Promise<never>((_, reject) => {
        ctx.signal?.addEventListener('abort', () => reject(abortError()), { once: true });
      });
      return { content: 'never' };
    },
  });
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [providerPlugin('prov', script.provider), toolsPlugin('tools', [slow])],
    approve: async () => ({ allowed: true, scope: 'once' }),
  });
  const session = await host.createSession();

  const running = session.run('go');
  await waitFor(() => host.harness.operations.count('tools', ['tool']) === 1, 1_000, '工具在途');
  const state = await host.drainPlugin('tools', { mode: 'abort' });
  assert.equal(state.state, 'unloaded');

  const result = await running;
  assert.equal(result.reason, 'stop');
  const toolMessage = session.view().messages.find((message) => message.role === 'tool');
  const block = toolMessage?.blocks[0];
  if (block?.type === 'tool_result') {
    assert.equal(block.isError, true);
    assert.match(block.content, /aborted|插件卸载/);
  } else {
    assert.fail('缺少工具结果');
  }

  await host.close();
});

test('dispose 超时被强制撤销并记录疑似资源泄漏，其他插件不受影响', async () => {
  const { logger, warnings } = captureLogger();
  const stuck: Plugin = {
    id: 'stuck',
    setup() {},
    dispose: () => new Promise<void>(() => undefined),
  };
  const host = await createHost({
    config: {
      ...baseConfig,
      pluginsConfig: { stuck: { disposeTimeoutMs: 20 } },
    },
    configFiles: false,
    plugins: [stuck, toolsPlugin('healthy', [testTool({ name: 'echo' })])],
    logger,
  });

  const state = await host.drainPlugin('stuck');
  assert.equal(state.state, 'unloaded');
  assert.ok(warnings.some((warning) => /疑似资源泄漏/.test(warning)));
  assert.equal(host.activePluginIds().includes('healthy'), true);
  assert.equal(host.harness.registry.resolveTool('echo')?.name, 'echo');

  await host.close();
});

test('dispose 抛错只记日志，仍完成撤销并继续卸载其他插件', async () => {
  const { logger, warnings } = captureLogger();
  const boom: Plugin = {
    id: 'boom',
    setup() {},
    dispose() {
      throw new Error('dispose boom');
    },
  };
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [boom, toolsPlugin('healthy', [testTool({ name: 'echo' })])],
    logger,
  });

  const state = await host.drainPlugin('boom');
  assert.equal(state.state, 'unloaded');
  assert.ok(warnings.some((warning) => /dispose 失败/.test(warning)));
  assert.equal(host.activePluginIds().includes('healthy'), true);

  await host.close();
});

test('setup 超时后迟到的注册被忽略并告警', async () => {
  const { logger, warnings } = captureLogger();
  const late: Plugin = {
    id: 'late',
    async setup(ctx) {
      await delay(40);
      try {
        ctx.registerTool(testTool({ name: 'late_tool' }));
      } catch {
        // 暂存区已关闭；宿主侧应记录迟到注册的告警。
      }
    },
  };
  const host = await createHost({
    config: {
      ...baseConfig,
      pluginsConfig: { late: { setupTimeoutMs: 10 } },
    },
    configFiles: false,
    plugins: [late],
    logger,
  });

  assert.equal(stateOf(host, 'late'), 'failed');
  assert.match(host.pluginStates()[0]?.lastError ?? '', /超时/);
  await delay(80);
  assert.deepEqual(host.harness.registry.listTools(), []);
  assert.ok(warnings.some((warning) => /迟到的注册/.test(warning)));

  await host.close();
});

test('store 有活跃会话时默认拒绝卸载，force 先 flush 再关闭', async () => {
  const appended: HarnessEvent[] = [];
  const store: SessionStore = {
    async init() {},
    async append(_sessionId, events) {
      appended.push(...events);
    },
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

  const session = await host.createSession({ id: 'sess-store' });
  await host.flush();
  assert.ok(appended.some((event) => event.type === 'session.created'));

  await assert.rejects(
    host.drainPlugin('fake-store'),
    (err: unknown) => err instanceof PluginLifecycleError && err.code === 'store_in_use',
  );
  assert.equal(host.hasStore(), true);

  const state = await host.drainPlugin('fake-store', { force: true });
  assert.equal(state.state, 'unloaded');
  assert.equal(host.hasStore(), false);
  assert.deepEqual(await host.listSessions(), []);
  await assert.rejects(
    host.resumeSession(session.id),
    (err: unknown) => err instanceof HostError && err.code === 'store_unavailable',
  );

  // 强制卸载后会话继续在内存中可用。
  const continued = await session.run('仍然可用');
  assert.equal(continued.reason, 'error'); // 没有 Provider，明确报错而不是挂死

  await host.close();
});

test('未知插件与已失败插件的 drain 行为明确', async () => {
  const broken: Plugin = {
    id: 'broken',
    setup() {
      throw new Error('setup boom');
    },
  };
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [broken],
  });

  await assert.rejects(
    host.drainPlugin('missing'),
    (err: unknown) => err instanceof PluginLifecycleError && err.code === 'unknown_plugin',
  );
  const state = await host.drainPlugin('broken');
  assert.equal(state.state, 'failed');

  await host.close();
});

test('插件失败与会话创建都会更新 plugins.changed 与活跃插件集', async () => {
  const events: HarnessEvent[] = [];
  const broken: Plugin = {
    id: 'broken',
    setup() {
      throw new Error('setup boom');
    },
  };
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [broken, toolsPlugin('tools', [testTool({ name: 'echo' })])],
    onEvent: (event) => events.push(event),
  });
  assert.deepEqual(host.activePluginIds(), ['tools']);

  const changed = events.filter(
    (event): event is Extract<HarnessEvent, { type: 'plugins.changed' }> =>
      event.type === 'plugins.changed',
  );
  assert.ok(changed.some((event) => event.id === 'broken' && event.state === 'failed'));
  const active = changed.find((event) => event.id === 'tools' && event.state === 'active');
  assert.deepEqual(active?.tools, ['echo']);

  await host.close();
});

function stateOf(host: Host, id: string): string | undefined {
  return host.pluginStates().find((state) => state.id === id)?.state;
}

function captureLogger(): { logger: Logger; warnings: string[] } {
  const warnings: string[] = [];
  const logger: Logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: (message) => {
      warnings.push(message);
    },
    error: (message) => {
      warnings.push(message);
    },
  };
  return { logger, warnings };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}
