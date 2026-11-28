import test from 'node:test';
import assert from 'node:assert/strict';
import { PluginOperations, HarnessError } from '@once/kernel';
import {
  abortError,
  createScriptedProvider,
  createTestKernel,
  loadPlugin,
  makePlugin,
  providerPlugin,
  testTool,
  toolsPlugin,
  waitFor,
} from './helpers.ts';

test('在途操作计数、按类型等待与超时', async () => {
  const operations = new PluginOperations();
  const tool = operations.begin('p', 'tool');
  const hook = operations.begin('p', 'hook');

  assert.deepEqual(operations.snapshot('p'), {
    total: 2,
    tool: 1,
    provider: 0,
    command: 0,
    hook: 1,
  });
  assert.equal(operations.count('p', ['tool']), 1);
  assert.equal(operations.count('p', ['provider']), 0);

  const timedOut = await operations.wait('p', { timeoutMs: 10, kinds: ['tool'] });
  assert.equal(timedOut, false);

  tool.end();
  tool.end();
  assert.equal(operations.count('p'), 1);
  assert.equal(await operations.wait('p', { timeoutMs: 10, kinds: ['tool'] }), true);

  hook.end();
  assert.equal(await operations.wait('p', { timeoutMs: 10 }), true);
});

test('abort 触发操作信号，revoke 清空记录并唤醒等待者', async () => {
  const operations = new PluginOperations();
  const tool = operations.begin('p', 'tool');
  let aborted = false;
  tool.signal.addEventListener('abort', () => {
    aborted = true;
  });

  const waiting = operations.wait('p', { timeoutMs: 20 });
  assert.equal(operations.abort('p'), 1);
  assert.equal(aborted, true);
  assert.equal(await waiting, false);

  const provider = operations.begin('p', 'provider');
  const release = operations.wait('p', { timeoutMs: 1_000 });
  operations.revoke('p');
  assert.equal(provider.signal.aborted, true);
  assert.equal(await release, true);
  assert.equal(operations.count('p'), 0);
});

test('Provider 在途流被插件 abort 时，turn 结束为 aborted', async () => {
  const { harness } = createTestKernel();
  const script = createScriptedProvider([{ hang: true }]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });

  const running = session.run('hello');
  await waitFor(() => harness.operations.count('prov', ['provider']) === 1, 1_000, 'Provider 在途');
  assert.equal(harness.operations.abort('prov'), 1);

  const result = await running;
  assert.equal(result.reason, 'aborted');
  assert.equal(harness.operations.count('prov'), 0);
});

test('工具执行被插件 abort 时回灌结构化错误，turn 继续', async () => {
  const { harness } = createTestKernel();
  const script = createScriptedProvider([
    { toolCalls: [{ id: 'c1', name: 'slow', input: { value: 'x' } }] },
    { text: '继续' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    toolsPlugin('tools', [
      testTool({
        name: 'slow',
        execute: async (_input, ctx) => {
          await new Promise<never>((_, reject) => {
            ctx.signal?.addEventListener('abort', () => reject(abortError()), { once: true });
          });
          return { content: 'never' };
        },
      }),
    ]),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });

  const running = session.run('hello');
  await waitFor(() => harness.operations.count('tools', ['tool']) === 1, 1_000, '工具在途');
  harness.operations.abort('tools');

  const result = await running;
  assert.equal(result.reason, 'stop');
  const toolMessage = session.view().messages.find((message) => message.role === 'tool');
  const block = toolMessage?.blocks[0];
  assert.equal(block?.type, 'tool_result');
  if (block?.type === 'tool_result') {
    assert.equal(block.isError, true);
    assert.match(block.content, /aborted/);
  }
});

test('命令被插件 abort 时返回结构化错误', async () => {
  const { harness } = createTestKernel();
  await loadPlugin(
    harness,
    makePlugin('cmdplugin', (ctx) => {
      ctx.registerCommand({
        name: 'slow',
        description: '慢命令',
        async run(commandCtx) {
          await new Promise<never>((_, reject) => {
            commandCtx.signal?.addEventListener('abort', () => reject(abortError()), {
              once: true,
            });
          });
          return {};
        },
      });
    }),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });

  const running = harness.invokeCommand(session.id, 'slow', '');
  await waitFor(() => harness.operations.count('cmdplugin', ['command']) === 1, 1_000, '命令在途');
  harness.operations.abort('cmdplugin');

  await assert.rejects(
    running,
    (err: unknown) => err instanceof HarnessError && err.code === 'aborted',
  );
  assert.equal(harness.operations.count('cmdplugin'), 0);
});
