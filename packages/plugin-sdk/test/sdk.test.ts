import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTestKernel,
  definePlugin,
  runPluginConformanceTests,
  type ChatRequest,
  type Plugin,
  type Provider,
  type ProviderEvent,
  type Tool,
} from '@once/plugin-sdk';

test('definePlugin 原样返回并保留类型', () => {
  const plugin: Plugin = { id: 'demo', setup() {} };
  assert.equal(definePlugin(plugin), plugin);
});

test('createTestKernel 默认回显 Provider 完成一次闭环', async () => {
  const kernel = createTestKernel();
  const result = await kernel.run('hello');
  assert.equal(result.reason, 'stop');
  const messages = kernel.session()?.view().messages ?? [];
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[1], {
    role: 'assistant',
    blocks: [{ type: 'text', text: 'echo:hello' }],
  });
  assert.ok(kernel.events.some((event) => event.type === 'turn.finished'));
});

test('createTestKernel 注入工具与 context.build 钩子，loadPlugin 可追加插件', async () => {
  const requests: ChatRequest[] = [];
  const provider: Provider = {
    id: 'recorder',
    listModels: () => [
      { id: 'model', contextWindow: 8_000, maxOutputTokens: 1_000, supportsTools: true },
    ],
    async *stream(request): AsyncIterable<ProviderEvent> {
      requests.push(request);
      yield { type: 'text', index: 0, delta: 'ok' };
      yield { type: 'finish', reason: 'stop' };
    },
  };
  const kernel = createTestKernel({
    provider,
    tools: [echoTool()],
    hooks: {
      'context.build': ({ draft }) => {
        draft.system.push({ id: 'test.system', text: 'be useful' });
      },
    },
  });
  let turnStarts = 0;
  await kernel.loadPlugin({
    id: 'extra',
    setup(ctx) {
      ctx.on('turn.start', () => {
        turnStarts++;
      });
    },
  });

  await kernel.run('hi');
  assert.equal(turnStarts, 1);
  assert.deepEqual(requests[0]?.system, [{ id: 'test.system', text: 'be useful' }]);
  assert.deepEqual(requests[0]?.tools.map((tool) => tool.name), ['echo']);
});

test('一致性测试通过：清单、setup、钩子取消、dispose 幂等、卸载后无调用与冲突', async () => {
  const lifecycle: string[] = [];
  const report = await runPluginConformanceTests(
    {
      id: 'good-plugin',
      setup(ctx) {
        ctx.registerTool(echoTool());
        ctx.on('turn.start', () => undefined);
        ctx.onDispose(() => {
          lifecycle.push('onDispose');
        });
      },
      dispose() {
        lifecycle.push('dispose');
      },
    },
    { manifest: { apiVersion: 1, main: './index.js' }, platform: 'darwin' },
  );
  assert.equal(report.passed, true, JSON.stringify(report.cases));
  assert.deepEqual(
    report.cases.map((item) => item.name),
    [
      'plugin-shape',
      'manifest',
      'setup',
      'hook-cancellation',
      'dispose-idempotent',
      'unload',
      'post-unload-no-calls',
      'registration-conflict',
    ],
  );
  assert.deepEqual(lifecycle, ['dispose', 'dispose', 'onDispose']);
});

test('一致性测试报告 setup 失败（同插件重复工具名）', async () => {
  const report = await runPluginConformanceTests({
    id: 'bad-setup',
    setup(ctx) {
      ctx.registerTool(echoTool());
      ctx.registerTool(echoTool());
    },
  });
  assert.equal(report.passed, false);
  assert.equal(report.cases.find((item) => item.name === 'setup')?.passed, false);
  assert.match(report.cases.find((item) => item.name === 'setup')?.error ?? '', /重复|冲突/);
});

test('一致性测试报告清单版本不兼容', async () => {
  const report = await runPluginConformanceTests(
    { id: 'old-plugin', setup() {} },
    { manifest: { apiVersion: 99, main: './index.js' } },
  );
  assert.equal(report.passed, false);
  assert.equal(report.cases.find((item) => item.name === 'manifest')?.passed, false);
  assert.match(report.cases.find((item) => item.name === 'manifest')?.error ?? '', /apiVersion/);
});

function echoTool(): Tool {
  return {
    name: 'echo',
    description: '回显',
    inputSchema: {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
    },
    annotations: { readOnly: true },
    async execute(input) {
      return { content: `echo:${String((input as { value: string }).value)}` };
    },
  };
}
