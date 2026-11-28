import test from 'node:test';
import assert from 'node:assert/strict';
import { currentPlatform } from '@once/platform';
import promptPlugin, { createPromptPlugin } from '@once/plugin-prompt-default';
import {
  createScriptedProvider,
  createTestKernel,
  loadPlugin,
  providerPlugin,
} from '../../../packages/kernel/test/helpers.ts';

test('context.build 注入系统段、cwd 与平台，且不进入消息历史', async () => {
  const { harness } = createTestKernel();
  const script = createScriptedProvider([{ text: '完成' }]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(harness, promptPlugin);

  const session = await harness.createSession({ cwd: '/work/demo', model: 'scripted/model' });
  await session.run('hi');

  const system = script.calls[0]?.system ?? [];
  assert.deepEqual(
    system.map((section) => section.id),
    ['prompt.default', 'prompt.cwd', 'prompt.platform'],
  );
  assert.match(system[1]?.text ?? '', /\/work\/demo/);
  const expectedPlatform =
    currentPlatform() === 'darwin' ? 'macOS' : currentPlatform() === 'win32' ? 'Windows' : 'other';
  assert.match(system[2]?.text ?? '', new RegExp(expectedPlatform));

  const messages = session.view().messages;
  assert.ok(!messages.some((message) => JSON.stringify(message).includes('工作目录')));
});

test('没有提示词插件时循环照常运行，system 为空', async () => {
  const { harness } = createTestKernel();
  const script = createScriptedProvider([{ text: 'ok' }]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  const result = await session.run('hi');
  assert.equal(result.reason, 'stop');
  assert.deepEqual(script.calls[0]?.system, []);
});

test('插件配置可追加 instructions', async () => {
  const { harness } = createTestKernel();
  const script = createScriptedProvider([{ text: 'ok' }]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(harness, createPromptPlugin({ instructions: '只修改必要文件。' }));

  const session = await harness.createSession({ cwd: '/tmp', model: 'scripted/model' });
  await session.run('hi');
  assert.match(script.calls[0]?.system[0]?.text ?? '', /只修改必要文件/);
});
