import test from 'node:test';
import assert from 'node:assert/strict';
import { HarnessError, silentLogger, type HarnessEvent, type Provider } from '@once/kernel';
import {
  createTestKernel,
  loadPlugin,
  makePlugin,
  testTool,
  toolsPlugin,
} from './helpers.ts';

test('插件贡献先暂存，commit 后才可见，revoke 后原子撤销', async () => {
  const { harness } = createTestKernel();
  const tool = testTool({ name: 'staged_tool' });
  const ctx = harness.createPluginContext({ id: 'p1', dataDir: '/tmp/p1' });

  ctx.registerTool(tool);
  assert.equal(harness.registry.resolveTool('staged_tool'), undefined);
  assert.deepEqual(harness.registry.listTools(), []);

  harness.commitPlugin('p1');
  assert.equal(harness.registry.resolveTool('staged_tool')?.name, 'staged_tool');

  assert.throws(
    () => ctx.registerTool(testTool({ name: 'late_tool' })),
    (err: unknown) => err instanceof HarnessError && err.code === 'staging_closed',
  );

  let disposed = 0;
  ctx.onDispose(() => {
    disposed++;
  });
  await harness.revokePlugin('p1');
  assert.equal(harness.registry.resolveTool('staged_tool'), undefined);
  assert.equal(disposed, 1);
});

test('工具名冲突使后提交的插件整体失败，先提交的插件不受影响', async () => {
  const { harness } = createTestKernel();
  await loadPlugin(harness, toolsPlugin('first', [testTool({ name: 'same_name' })]));

  const ctx = harness.createPluginContext({ id: 'second', dataDir: '/tmp/second' });
  ctx.registerTool(testTool({ name: 'same_name' }));
  assert.throws(
    () => harness.commitPlugin('second'),
    (err: unknown) => err instanceof HarnessError && err.code === 'conflict',
  );

  assert.equal(harness.registry.resolveTool('same_name')?.name, 'same_name');
  assert.equal(harness.registry.snapshot().tools.length, 1);
});

test('同一插件内重复工具名在暂存阶段即报错', () => {
  const { harness } = createTestKernel();
  const ctx = harness.createPluginContext({ id: 'p1', dataDir: '/tmp/p1' });
  ctx.registerTool(testTool({ name: 'dup' }));
  assert.throws(
    () => ctx.registerTool(testTool({ name: 'dup' })),
    (err: unknown) => err instanceof HarnessError && err.code === 'conflict',
  );
});

test('重复插件 id 被拒绝，不会覆盖已装载插件', async () => {
  const { harness } = createTestKernel();
  await loadPlugin(harness, toolsPlugin('p1', [testTool({ name: 'a' })]));
  assert.throws(
    () => harness.createPluginContext({ id: 'p1', dataDir: '/tmp/p1-again' }),
    (err: unknown) => err instanceof HarnessError && err.code === 'conflict',
  );
  assert.equal(harness.registry.resolveTool('a')?.name, 'a');
});

test('插件事件必须以 plugin: 开头，订阅在 revoke 后失效', async () => {
  const { harness, events } = createTestKernel();
  const received: HarnessEvent[] = [];
  const ctx = harness.createPluginContext({ id: 'p1', dataDir: '/tmp/p1' });
  assert.throws(
    () => ctx.emit('bad.type', { ok: true }),
    (err: unknown) => err instanceof HarnessError && err.code === 'invalid_plugin_event',
  );

  ctx.subscribe((event) => received.push(event));
  ctx.emit('plugin:p1:demo', { ok: true }, { sessionId: 's1', durable: false });
  assert.equal(received.length, 0);

  harness.commitPlugin('p1');
  ctx.emit('plugin:p1:demo', { ok: true }, { sessionId: 's1', durable: false });
  assert.equal(received.length, 1);
  assert.equal(events.at(-1)?.type, 'plugin:p1:demo');

  await harness.revokePlugin('p1');
  assert.throws(
    () => ctx.emit('plugin:p1:demo', { ok: true }, { sessionId: 's1', durable: false }),
    (err: unknown) => err instanceof HarnessError && err.code === 'plugin_unloaded',
  );
  harness.events.emit({
    type: 'turn.started',
    sessionId: 's1',
    turnId: 't1',
    durable: true,
    input: { text: 'hi' },
  });
  assert.equal(received.length, 1);
});

test('onDispose 按注册反序执行，单个失败不影响其他清理', async () => {
  const { harness } = createTestKernel();
  const order: string[] = [];
  const ctx = harness.createPluginContext({ id: 'p1', dataDir: '/tmp/p1' });
  ctx.onDispose(() => {
    order.push('first');
  });
  ctx.onDispose(() => {
    order.push('second');
    throw new Error('cleanup boom');
  });
  harness.commitPlugin('p1');
  await harness.revokePlugin('p1');
  assert.deepEqual(order, ['second', 'first']);
});

test('暂停插件后其工具不再解析，恢复后重新可见', async () => {
  const { harness } = createTestKernel();
  await loadPlugin(harness, toolsPlugin('p1', [testTool({ name: 'toggle' })]));
  assert.equal(harness.registry.resolveTool('toggle')?.name, 'toggle');

  harness.suspendPlugin('p1', true);
  assert.equal(harness.registry.resolveTool('toggle'), undefined);
  assert.deepEqual(harness.registry.listTools(), []);

  harness.suspendPlugin('p1', false);
  assert.equal(harness.registry.resolveTool('toggle')?.name, 'toggle');
});

test('钩子取消函数在插件提交后仍然有效', async () => {
  const { harness } = createTestKernel();
  let calls = 0;
  const plugin = makePlugin('p1', (ctx) => {
    const off = ctx.on('turn.start', () => {
      calls++;
    });
    off();
  });
  await loadPlugin(harness, plugin);
  await harness.hooks.run(
    'turn.start',
    {
      session: {
        id: 's1',
        cwd: '/work',
        model: 'scripted/model',
        messages: [],
        status: 'idle',
      },
      turnId: 't1',
      input: { text: 'hi' },
    },
    { sessionId: 's1', log: silentLogger },
  );
  assert.equal(calls, 0);
});

test('提交冲突后 revoke 仍执行 setup 阶段的 onDispose，且不破坏先注册插件', async () => {
  const { harness } = createTestKernel();
  await loadPlugin(harness, toolsPlugin('first', [testTool({ name: 'same' })]));

  let disposed = 0;
  const ctx = harness.createPluginContext({ id: 'second', dataDir: '/tmp/second' });
  ctx.registerTool(testTool({ name: 'same' }));
  ctx.onDispose(() => {
    disposed++;
  });
  assert.throws(() => harness.commitPlugin('second'));
  await harness.revokePlugin('second');

  assert.equal(disposed, 1);
  assert.equal(harness.registry.resolveTool('same')?.name, 'same');
});

test('插件 durable 事件推进会话 lastSeq，transient 事件不推进', async () => {
  const { harness } = createTestKernel();
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  const before = session.lastSeq();
  const ctx = harness.createPluginContext({ id: 'audit', dataDir: '/tmp/audit' });
  harness.commitPlugin('audit');

  // transient 事件占用事件总线的 seq，但不进入持久化历史。
  ctx.emit('plugin:audit:trace', { step: 1 }, { sessionId: session.id, durable: false });
  assert.equal(session.lastSeq(), before);

  ctx.emit('plugin:audit:event', { step: 2 }, { sessionId: session.id, durable: true });
  assert.equal(session.lastSeq(), before + 2);
});

test('插件卸载后 ctx 不再接受注册/订阅/事件，旧注册也已撤销', async () => {
  const { harness } = createTestKernel();
  const ctx = harness.createPluginContext({ id: 'p', dataDir: '/tmp/p' });
  let hookCalls = 0;
  const received: HarnessEvent[] = [];
  ctx.on('turn.start', () => {
    hookCalls++;
  });
  ctx.subscribe((event) => received.push(event));
  harness.commitPlugin('p');
  await harness.revokePlugin('p');

  const operations = [
    () => ctx.registerTool(testTool({ name: 'late' })),
    () => ctx.on('turn.start', () => undefined),
    () => ctx.subscribe(() => undefined),
    () => ctx.onDispose(() => undefined),
    () => ctx.emit('plugin:p:late', {}),
  ];
  for (const operation of operations) {
    assert.throws(
      operation,
      (err: unknown) => err instanceof HarnessError && err.code === 'plugin_unloaded',
    );
  }

  await harness.hooks.run(
    'turn.start',
    {
      session: {
        id: 's1',
        cwd: '/work',
        model: 'scripted/model',
        messages: [],
        status: 'idle',
      },
      turnId: 't1',
      input: { text: 'hi' },
    },
    { sessionId: 's1', log: silentLogger },
  );
  harness.events.emit({
    type: 'turn.started',
    sessionId: 's1',
    turnId: 't1',
    durable: true,
    input: { text: 'hi' },
  });
  assert.equal(hookCalls, 0);
  assert.equal(received.length, 0);
});

test('插件可只读解析已注册 Provider，卸载后失效', async () => {
  const { harness } = createTestKernel();
  const provider: Provider = {
    id: 'prov',
    listModels: () => [{ id: 'model', contextWindow: 1000, maxOutputTokens: 100, supportsTools: true }],
    async *stream() {
      yield { type: 'finish', reason: 'stop' };
    },
  };
  const owner = harness.createPluginContext({ id: 'prov-plugin', dataDir: '/tmp/prov' });
  owner.registerProvider(provider);
  harness.commitPlugin('prov-plugin');

  const consumer = harness.createPluginContext({ id: 'consumer', dataDir: '/tmp/consumer' });
  const resolved = consumer.resolveProvider('prov/model');
  assert.equal(resolved?.provider, provider);
  assert.equal(resolved?.modelId, 'model');
  assert.equal(resolved?.owner, 'prov-plugin');
  assert.equal(consumer.resolveProvider('missing/model'), undefined);

  await harness.revokePlugin('prov-plugin');
  assert.equal(consumer.resolveProvider('prov/model'), undefined);
});
