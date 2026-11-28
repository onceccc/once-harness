import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  silentLogger,
  type HarnessEvent,
  type Plugin,
  type Provider,
  type ProviderEvent,
  type SessionStore,
} from '@once/kernel';
import {
  HostError,
  PluginLifecycleError,
  createHost,
  type Host,
  type HostOptions,
} from '@once/host';
import { createContextBudgetPlugin, COMPACTED_EVENT } from '@once/plugin-context-budget';
import storePlugin from '@once/plugin-store-jsonl';
import shellPlugin from '@once/plugin-tools-shell';
import {
  createScriptedProvider,
  providerPlugin,
  testTool,
  toolsPlugin,
  waitFor,
} from '../../kernel/test/helpers.ts';

const root = (dataDir: string): HostOptions => ({
  config: { model: 'scripted/model', cwd: dataDir, dataDir },
  configFiles: false,
});

const allow = async () => ({ allowed: true, scope: 'once' as const });

test('1. 热禁用 tools-shell：在途调用等待结束，下一轮工具列表移除', async () => {
  await withRoot(async (dataDir) => {
    const script = createScriptedProvider([
      {
        toolCalls: [
          { id: 'c1', name: 'shell', input: { command: 'node -e "setTimeout(function(){},300)"' } },
        ],
      },
      { text: 'done' },
    ]);
    const host = await createHost({
      ...root(dataDir),
      plugins: [providerPlugin('prov', script.provider), shellPlugin],
      approve: allow,
      logger: silentLogger,
    });
    try {
      const session = await host.createSession();
      const running = session.run('go');
      await waitFor(
        () => host.harness.operations.count(shellPlugin.id, ['tool']) === 1,
        5_000,
        'shell 在途',
      );
      const state = await host.disablePlugin(shellPlugin.id, { mode: 'wait' });
      assert.equal(state.state, 'unloaded');
      const result = await running;
      assert.equal(result.reason, 'stop');
      assert.deepEqual(
        script.calls[0]?.tools.map((tool) => tool.name).includes('shell'),
        true,
      );
      assert.deepEqual(
        script.calls[1]?.tools.map((tool) => tool.name).includes('shell'),
        false,
      );
      const block = session.view().messages.find((message) => message.role === 'tool')?.blocks[0];
      assert.equal(block?.type === 'tool_result' ? block.isError : true, false);
    } finally {
      await host.close();
    }
  });
});

test('2. 热启用：新安装插件工具立即进入下一轮工具列表', async () => {
  await withRoot(async (dataDir) => {
    const script = createScriptedProvider([{ text: 'one' }, { text: 'two' }]);
    const host = await createHost({
      ...root(dataDir),
      plugins: [providerPlugin('prov', script.provider)],
      npmRunner: fakeNpm(),
      logger: silentLogger,
    });
    try {
      const installed = await host.installPlugin('new-plugin@1.0.0');
      assert.equal(installed.state.state, 'active');
      assert.ok(host.harness.registry.resolveTool('new_tool'));
      const session = await host.createSession();
      await session.run('go');
      assert.equal(
        script.calls.at(-1)?.tools.map((tool) => tool.name).includes('new_tool'),
        true,
      );
    } finally {
      await host.close();
    }
  });
});

test('3. 热重载 Provider：下一轮使用新配置；活跃 turn 默认拒绝，force 中止', async () => {
  await withRoot(async (dataDir) => {
    const host = await createHost({
      config: {
        model: 'label/model',
        cwd: '/work',
        dataDir,
        pluginsConfig: { labelprov: { label: 'v1' } },
      },
      configFiles: false,
      plugins: [labelProviderPlugin()],
      logger: silentLogger,
    });
    try {
      const session = await host.createSession();
      await session.run('one');
      assert.equal(assistantText(session.view().messages), 'label:v1');

      host.setConfig('pluginsConfig.labelprov', { label: 'hang' });
      await host.reloadPlugin('labelprov');
      const running = session.run('hang');
      await waitFor(
        () => host.harness.operations.count('labelprov', ['provider']) === 1,
        5_000,
        'Provider 在途',
      );
      await assert.rejects(
        host.reloadPlugin('labelprov'),
        (err: unknown) => err instanceof PluginLifecycleError && err.code === 'plugin_busy',
      );
      host.setConfig('pluginsConfig.labelprov', { label: 'v3' });
      const state = await host.reloadPlugin('labelprov', { force: true });
      assert.equal(state.state, 'active');
      const aborted = await running;
      assert.equal(aborted.reason, 'aborted');
      await session.run('three');
      assert.equal(assistantText(session.view().messages), 'label:v3');
    } finally {
      await host.close();
    }
  });
});

test('4. 策略替换：禁用默认策略回落到内核 ask；装入新策略按新规则判定且历史不变', async () => {
  await withRoot(async (dataDir) => {
    const script = createScriptedProvider([
      { toolCalls: [{ id: 'c1', name: 'w', input: { value: 'a' } }] },
      { text: 'done' },
      { toolCalls: [{ id: 'c2', name: 'w', input: { value: 'b' } }] },
      { text: 'blocked' },
    ]);
    const events: HarnessEvent[] = [];
    const host = await createHost({
      ...root(dataDir),
      plugins: [
        providerPlugin('prov', script.provider),
        toolsPlugin('tools', [testTool({ name: 'w', readOnly: false })]),
        policyPlugin('policy-allow', { action: 'allow' }),
        policyPlugin('policy-deny', { action: 'deny', reason: 'blocked by policy' }),
      ],
      approve: allow,
      onEvent: (event) => events.push(event),
      logger: silentLogger,
    });
    try {
      await host.disablePlugin('policy-deny');
      const session = await host.createSession();
      await session.run('allow');
      const before = events.filter((event) => event.durable).map((event) => ({ ...event }));

      await host.disablePlugin('policy-allow');
      await host.enablePlugin('policy-deny');
      await session.run('deny');

      const completed = events.filter(
        (event): event is Extract<HarnessEvent, { type: 'tool.completed' }> =>
          event.type === 'tool.completed',
      );
      assert.equal(completed[0]?.isError, false);
      assert.equal(completed[1]?.isError, true);
      assert.match(completed[1]?.content ?? '', /blocked by policy/);

      const durable = events.filter((event) => event.durable);
      assert.deepEqual(durable.slice(0, before.length), before);
    } finally {
      await host.close();
    }
  });
});

test('5. 压缩插拔：启用时产生压缩视图，禁用后不再压缩，durable 日志不变', async () => {
  await withRoot(async (dataDir) => {
    const long = 'A'.repeat(400);
    const script = createScriptedProvider([{ text: long }, { text: long }, { text: long }]);
    const events: HarnessEvent[] = [];
    const host = await createHost({
      ...root(dataDir),
      plugins: [
        providerPlugin('prov', script.provider),
        createContextBudgetPlugin({ maxInputTokens: 20, keepRecentMessages: 1 }),
      ],
      onEvent: (event) => events.push(event),
      logger: silentLogger,
    });
    try {
      const session = await host.createSession();
      await session.run('first');
      await session.run('second');
      assert.ok(events.some((event) => event.type === COMPACTED_EVENT));
      const durableBefore = events.filter((event) => event.durable).map((event) => ({ ...event }));
      const compactedBefore = events.filter((event) => event.type === COMPACTED_EVENT).length;

      await host.disablePlugin('@once/plugin-context-budget');
      await session.run('third');
      assert.equal(
        events.filter((event) => event.type === COMPACTED_EVENT).length,
        compactedBefore,
      );
      const durableAfter = events.filter((event) => event.durable);
      assert.deepEqual(durableAfter.slice(0, durableBefore.length), durableBefore);
    } finally {
      await host.close();
    }
  });
});

test('6. 崩溃隔离：setup 抛错/挂起不阻止宿主启动，状态与 lastError 可见', async () => {
  await withRoot(async (dataDir) => {
    const broken: Plugin = {
      id: 'broken',
      setup() {
        throw new Error('setup boom');
      },
    };
    const host = await createHost({
      ...root(dataDir),
      plugins: [broken, toolsPlugin('healthy', [testTool({ name: 'healthy_tool' })])],
      logger: silentLogger,
    });
    try {
      const state = host.pluginStates().find((item) => item.id === 'broken');
      assert.equal(state?.state, 'failed');
      assert.match(state?.lastError ?? '', /setup boom/);
      assert.equal(host.activePluginIds().includes('healthy'), true);
      assert.ok(host.harness.registry.resolveTool('healthy_tool'));
    } finally {
      await host.close();
    }
  });
});

test('7. 无硬依赖：同伴缺失时结构化降级，宿主与其它会话不受影响', async () => {
  await withRoot(async (dataDir) => {
    const script = createScriptedProvider([
      { toolCalls: [{ id: 'c1', name: 'needs_prov', input: {} }] },
      { text: 'one' },
      { toolCalls: [{ id: 'c2', name: 'needs_prov', input: {} }] },
      { text: 'two' },
      { text: 'other' },
    ]);
    const fallback = { ...script.provider, id: 'fallback' };
    const provA = { ...script.provider, id: 'provA' };
    const consumer: Plugin = {
      id: 'consumer',
      setup(ctx) {
        const inspect = () => ctx.inspect();
        ctx.registerTool({
          name: 'needs_prov',
          description: '依赖 provA',
          inputSchema: { type: 'object' },
          annotations: { readOnly: true },
          async execute() {
            return inspect().providers.includes('provA')
              ? { content: 'ok' }
              : { content: '[dependency_missing] provA 已卸载', isError: true };
          },
        });
      },
    };
    const host = await createHost({
      config: {
        model: 'fallback/model',
        cwd: '/work',
        dataDir,
      },
      configFiles: false,
      plugins: [providerPlugin('provA', provA), providerPlugin('fallback', fallback), consumer],
      approve: allow,
      logger: silentLogger,
    });
    try {
      const session = await host.createSession();
      await session.run('one');
      await host.disablePlugin('provA');
      await session.run('two');
      const toolMessages = session
        .view()
        .messages.filter((message) => message.role === 'tool')
        .flatMap((message) => message.blocks);
      const last = toolMessages.at(-1);
      assert.equal(last?.type === 'tool_result' ? last.isError : false, true);
      assert.match(last?.type === 'tool_result' ? last.content : '', /dependency_missing/);

      const other = await host.createSession({ id: 'other' });
      const result = await other.run('hello');
      assert.equal(result.reason, 'stop');
    } finally {
      await host.close();
    }
  });
});

test('8. 存储切换：无会话可切换；有会话拒绝并说明原因；force 后明确不可恢复', async () => {
  await withRoot(async (dataDir) => {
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
    const fakeStore: Plugin = {
      id: 'fake-store',
      setup(ctx) {
        ctx.registerStore(store);
      },
    };
    const host = await createHost({
      config: { model: 'scripted/model', cwd: '/work', dataDir, store: 'fake-store' },
      configFiles: false,
      plugins: [fakeStore],
      logger: silentLogger,
    });
    try {
      assert.equal(host.hasStore(), true);
      assert.equal((await host.disablePlugin('fake-store')).state, 'unloaded');
      assert.equal(host.hasStore(), false);
      assert.equal((await host.enablePlugin('fake-store')).state, 'active');
      assert.equal(host.hasStore(), true);
      assert.equal(inits, 2);

      const session = await host.createSession({ id: 'sess-store' });
      await assert.rejects(
        host.disablePlugin('fake-store'),
        (err: unknown) => err instanceof PluginLifecycleError && err.code === 'store_in_use',
      );
      assert.equal((await host.disablePlugin('fake-store', { force: true })).state, 'unloaded');
      assert.equal(host.hasStore(), false);
      await assert.rejects(
        host.resumeSession(session.id),
        (err: unknown) => err instanceof HostError && err.code === 'store_unavailable',
      );
    } finally {
      await host.close();
    }
  });
});

test('9. 中断恢复：启停插件后可 resume，半截 turn 被修复为错误结果', async () => {
  await withRoot(async (dataDir) => {
    const script = createScriptedProvider([{ text: 'hello' }]);
    const marker: Plugin = {
      id: 'marker',
      setup(ctx) {
        ctx.registerTool(testTool({ name: 'marker_tool' }));
      },
    };
    const options: HostOptions = {
      config: {
        model: 'scripted/model',
        cwd: '/work',
        dataDir,
        store: storePlugin.id,
      },
      configFiles: false,
      plugins: [providerPlugin('prov', script.provider), storePlugin, marker],
      logger: silentLogger,
    };
    const first = await createHost(options);
    const session = await first.createSession({ id: 'sess-recover' });
    await session.run('first');
    const original = session.view().messages.length;
    await first.disablePlugin('marker');
    await first.enablePlugin('marker');
    await first.flush();
    await first.close();

    const file = join(dataDir, 'sessions', 'sess-recover', 'events.jsonl');
    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    const last = JSON.parse(lines.at(-1) ?? '{}') as { seq?: number };
    const seq = last.seq ?? 0;
    const envelope = {
      sessionId: 'sess-recover',
      turnId: 'turn-partial',
      durable: true,
      at: Date.now(),
    };
    await appendFile(
      file,
      `${JSON.stringify({
        ...envelope,
        seq: seq + 1,
        type: 'turn.started',
        input: { text: 'partial' },
      })}\n`,
    );
    await appendFile(
      file,
      `${JSON.stringify({
        ...envelope,
        seq: seq + 2,
        type: 'message.committed',
        message: {
          role: 'assistant',
          blocks: [{ type: 'tool_call', id: 'c-partial', name: 'marker_tool', input: {} }],
        },
      })}\n`,
    );

    const second = await createHost({
      ...options,
      plugins: [providerPlugin('prov', createScriptedProvider([]).provider), storePlugin, marker],
    });
    try {
      const resumed = await second.resumeSession('sess-recover');
      const view = resumed.view();
      assert.equal(view.status, 'interrupted');
      assert.equal(view.messages.length, original + 3);
      const lastMessage = view.messages.at(-1);
      assert.equal(lastMessage?.role, 'tool');
      const block = lastMessage?.blocks[0];
      assert.equal(block?.type === 'tool_result' ? block.isError : false, true);
      assert.match(block?.type === 'tool_result' ? block.content : '', /中断/);
    } finally {
      await second.close();
    }
  });
});

test('10. 单写者：第二个宿主写同一数据目录被拒绝，JSONL 无交错行', async () => {
  await withRoot(async (dataDir) => {
    const script = createScriptedProvider([{ text: 'ok' }]);
    const options: HostOptions = {
      config: {
        model: 'scripted/model',
        cwd: '/work',
        dataDir,
        store: storePlugin.id,
      },
      configFiles: false,
      plugins: [providerPlugin('prov', script.provider), storePlugin],
      logger: silentLogger,
    };
    const first = await createHost(options);
    try {
      await assert.rejects(
        createHost(options),
        (err: unknown) => err instanceof HostError && err.code === 'store_init_failed',
      );
      const session = await first.createSession({ id: 'sess-single' });
      await session.run('hello');
      await first.flush();
    } finally {
      await first.close();
    }

    const lines = (await readFile(join(dataDir, 'sessions', 'sess-single', 'events.jsonl'), 'utf8'))
      .trim()
      .split('\n');
    for (const line of lines) {
      assert.doesNotThrow(() => JSON.parse(line));
    }
  });
});

function labelProviderPlugin(): Plugin {
  return {
    id: 'labelprov',
    setup(ctx) {
      const label = String(ctx.config['label'] ?? 'v1');
      const provider: Provider = {
        id: 'label',
        listModels: () => [
          { id: 'model', contextWindow: 8_000, maxOutputTokens: 1_000, supportsTools: true },
        ],
        async *stream(_request, signal): AsyncIterable<ProviderEvent> {
          if (label === 'hang') {
            await waitForAbort(signal);
            return;
          }
          yield { type: 'text', index: 0, delta: `label:${label}` };
          yield { type: 'finish', reason: 'stop' };
        },
      };
      ctx.registerProvider(provider);
    },
  };
}

function policyPlugin(
  id: string,
  decision: { action: 'allow' } | { action: 'deny'; reason: string },
): Plugin {
  return {
    id,
    setup(ctx) {
      ctx.on('tool.before', () => decision);
    },
  };
}

function fakeNpm(): NonNullable<HostOptions['npmRunner']> {
  return async (args, cwd) => {
    const verb = args[0];
    const spec = args[1];
    if (!verb || !spec) return;
    const name = spec.split('@')[0] ?? spec;
    if (verb === 'install') {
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
  id: 'new-plugin',
  setup(ctx) {
    ctx.registerTool({
      name: 'new_tool', description: 'new', inputSchema: { type: 'object' },
      annotations: { readOnly: true },
      async execute() { return { content: 'new' }; },
    });
  },
};
`,
      );
    }
    if (verb === 'uninstall') await rm(join(cwd, 'node_modules', spec), { recursive: true, force: true });
  };
}

function assistantText(messages: ReadonlyArray<{ role: string; blocks: Array<{ type: string; text?: string }> }>): string {
  const assistant = [...messages].reverse().find((message) => message.role === 'assistant');
  return assistant?.blocks.find((block) => block.type === 'text')?.text ?? '';
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_, reject) => {
    const abort = (): void => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    };
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function withRoot(run: (dataDir: string) => Promise<void>): Promise<void> {
  const dataDir = await mkdtemp(join(tmpdir(), 'once-accept-'));
  try {
    await run(dataDir);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
}
