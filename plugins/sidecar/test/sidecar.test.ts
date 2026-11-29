import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  createHarness,
  silentLogger,
  type Harness,
  type ToolContext,
} from '@once/plugin-sdk';
import sidecarPlugin, { readSidecarConfig, SIDECAR_PLUGIN_ID } from '@once/plugin-sidecar';

const DEMO = fileURLToPath(new URL('./fixtures/demo-plugin.mjs', import.meta.url));
const DENIED = fileURLToPath(new URL('./fixtures/denied-plugin.mjs', import.meta.url));

function toolContext(): ToolContext {
  return {
    sessionId: 's1',
    callId: 'c1',
    cwd: '/work',
    signal: new AbortController().signal,
    log: silentLogger,
  };
}

async function loadSidecar(overrides: Partial<Record<string, unknown>> = {}): Promise<Harness> {
  const harness = createHarness({
    harnessVersion: 'test',
    newId: (prefix) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`,
    logger: silentLogger,
  });
  const ctx = harness.createPluginContext({
    id: SIDECAR_PLUGIN_ID,
    dataDir: '/tmp/once-sidecar-test',
    config: { module: DEMO, ...overrides },
    logger: silentLogger,
  });
  await sidecarPlugin.setup(ctx);
  harness.commitPlugin(SIDECAR_PLUGIN_ID);
  return harness;
}

test('配置默认值与相对路径拒绝', () => {
  const config = readSidecarConfig({ module: '/abs/plugin.mjs' });
  assert.deepEqual(config.capabilities, ['tools', 'providers', 'commands', 'hooks', 'events']);
  assert.equal(config.callTimeoutMs, 60_000);
  assert.deepEqual(config.childConfig, {});
  assert.throws(() => readSidecarConfig({}), /缺少 module/);
  assert.throws(() => readSidecarConfig({ module: './local.mjs' }), /相对路径/);
  const custom = readSidecarConfig({
    module: '@scope/pkg',
    capabilities: ['tools', 'bogus'],
    config: { a: 1 },
    env: { FOO: 'bar' },
  });
  assert.deepEqual(custom.capabilities, ['tools']);
  assert.deepEqual(custom.childConfig, { a: 1 });
  assert.deepEqual(custom.env, { FOO: 'bar' });
});

test('工具经子进程执行，emit 事件回到父进程', async () => {
  const harness = await loadSidecar();
  try {
    const events: string[] = [];
    harness.subscribe((event) => events.push(event.type));
    const tool = harness.registry.resolveTool('sidecar_echo');
    assert.ok(tool);
    const result = await tool.execute({ value: 'hi' }, toolContext());
    assert.equal(result.content, 'sidecar:hi');
    assert.ok(events.includes('plugin:sidecar:ping'));
    const preview = await tool.preview?.({ value: 'p' }, toolContext());
    assert.equal((preview as { title?: string } | undefined)?.title, '侧车 p');
  } finally {
    await harness.revokePlugin(SIDECAR_PLUGIN_ID);
  }
});

test('Provider 流式事件经子进程转发', async () => {
  const harness = await loadSidecar();
  try {
    const resolved = harness.registry.resolveProvider('sidecar-provider/model');
    assert.ok(resolved);
    const events = [];
    for await (const event of resolved.provider.stream(
      { model: 'model', system: [], messages: [], tools: [] },
      new AbortController().signal,
    )) {
      events.push(event);
    }
    assert.ok(
      events.some((event) => event.type === 'text' && event.delta === 'sidecar:0'),
    );
    assert.ok(events.some((event) => event.type === 'finish'));
  } finally {
    await harness.revokePlugin(SIDECAR_PLUGIN_ID);
  }
});

test('命令与钩子经子进程转发', async () => {
  const harness = await loadSidecar();
  try {
    const session = await harness.createSession({ cwd: '/work', model: 'sidecar-provider/model' });
    const command = await harness.invokeCommand(session.id, 'sidecar_cmd', 'abc');
    assert.equal(command.content, 'cmd:abc');

    const outcome = await harness.hooks.decideToolBefore(
      {
        call: { id: 'c1', name: 'blocked', input: {} },
        tool: { name: 'blocked', description: 'blocked', inputSchema: { type: 'object' } },
      },
      { sessionId: session.id, log: silentLogger },
    );
    assert.deepEqual(outcome.decision, { action: 'deny', reason: 'blocked by sidecar' });
    assert.equal(outcome.source, 'hook');
  } finally {
    await harness.revokePlugin(SIDECAR_PLUGIN_ID);
  }
});

test('未授予的能力在 setup 阶段被拒绝', async () => {
  const harness = createHarness({ harnessVersion: 'test', newId: (p) => `${p}-1`, logger: silentLogger });
  const ctx = harness.createPluginContext({
    id: SIDECAR_PLUGIN_ID,
    dataDir: '/tmp/once-sidecar-denied',
    config: { module: DENIED, capabilities: ['tools'] },
    logger: silentLogger,
  });
  await assert.rejects(async () => {
    await sidecarPlugin.setup(ctx);
  }, /capability_denied/);
  assert.deepEqual(harness.registry.listTools(), []);
});

test('子进程崩溃返回结构化错误，宿主可继续关闭', async () => {
  const harness = await loadSidecar();
  try {
    const tool = harness.registry.resolveTool('sidecar_echo');
    assert.ok(tool);
    const result = await tool.execute({ value: 'die' }, toolContext());
    assert.equal(result.isError, true);
    assert.match(result.content, /sidecar_unavailable/);
    const again = await tool.execute({ value: 'hi' }, toolContext());
    assert.equal(again.isError, true);
  } finally {
    await harness.revokePlugin(SIDECAR_PLUGIN_ID);
  }
});

test('事件从父进程投递到子进程', async () => {
  const harness = await loadSidecar();
  try {
    const session = await harness.createSession({ cwd: '/work', model: 'test/model' });
    harness.events.emit({
      type: 'plugin:test:ping',
      sessionId: session.id,
      durable: false,
      data: {},
    });
    const counter = harness.registry.resolveTool('sidecar_events');
    assert.ok(counter);
    const result = await counter.execute({}, toolContext());
    assert.ok(Number(result.content) >= 1, `子进程应收到事件，实际 ${result.content}`);
  } finally {
    await harness.revokePlugin(SIDECAR_PLUGIN_ID);
  }
});

