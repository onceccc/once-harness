import test from 'node:test';
import assert from 'node:assert/strict';
import type { ContextDraft, Message } from '@once/plugin-sdk';
import { silentLogger } from '@once/plugin-sdk';
import {
  COMPACTED_EVENT,
  createContextBudgetPlugin,
} from '@once/plugin-context-budget';
import {
  createScriptedProvider,
  createTestKernel,
  loadPlugin,
  providerPlugin,
  testTool,
  toolsPlugin,
} from '../../../packages/kernel/test/helpers.ts';

const LONG = '这是一个需要压缩的很长的历史消息。'.repeat(20);

test('超过阈值时压缩视图、保留首条用户消息，事件日志不变', async () => {
  const { harness, events } = createTestKernel();
  const script = createScriptedProvider(
    Array.from({ length: 6 }, () => ({ text: 'ok' })),
  );
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    createContextBudgetPlugin({ maxInputTokens: 150, keepRecentMessages: 4 }),
  );

  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  for (let index = 0; index < 6; index++) {
    const result = await session.run(`${index}:${LONG}`);
    assert.equal(result.reason, 'stop');
  }

  const request = script.calls.at(-1);
  assert.ok(request);
  assert.ok(request.system.some((section) => section.id === 'context.budget.summary'));
  assert.ok(request.messages.length < session.view().messages.length);
  const first = request.messages[0];
  assert.equal(first?.role, 'user');
  const firstText = first?.blocks[0];
  assert.equal(firstText?.type, 'text');
  if (firstText?.type === 'text') assert.match(firstText.text, /^0:/);

  // 持久化历史完整：6 轮 = 12 条消息。
  assert.equal(session.view().messages.length, 12);
  const compacted = events.filter((event) => event.type === COMPACTED_EVENT);
  assert.ok(compacted.length >= 1);
  assert.ok(compacted.every((event) => event.durable === false));
});

test('阈值足够高时不压缩，回传完整历史', async () => {
  const { harness } = createTestKernel();
  const script = createScriptedProvider(
    Array.from({ length: 6 }, () => ({ text: 'ok' })),
  );
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    createContextBudgetPlugin({ maxInputTokens: 10_000_000, keepRecentMessages: 4 }),
  );

  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  for (let index = 0; index < 6; index++) await session.run(`${index}:${LONG}`);

  const request = script.calls.at(-1);
  assert.ok(request);
  assert.ok(!request.system.some((section) => section.id === 'context.budget.summary'));
  assert.equal(request.messages.length, session.view().messages.length - 1);
});

test('压缩后的工具调用与结果成对出现，首条为 user', async () => {
  const { harness } = createTestKernel();
  const script = createScriptedProvider(
    Array.from({ length: 4 }, (_, turn) => [
      { toolCalls: [{ id: `c${turn}`, name: 'echo', input: { value: `v${turn}` } }] },
      { text: 'done' },
    ]).flat(),
  );
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(harness, toolsPlugin('tools', [testTool({ name: 'echo' })]));
  await loadPlugin(
    harness,
    createContextBudgetPlugin({ maxInputTokens: 120, keepRecentMessages: 4 }),
  );

  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  for (let index = 0; index < 4; index++) await session.run(`${index}:${LONG}`);

  const request = script.calls.at(-1);
  assert.ok(request);
  assert.equal(request.messages[0]?.role, 'user');

  const seenCalls = new Set<string>();
  for (const message of request.messages) {
    for (const block of message.blocks) {
      if (block.type === 'tool_call') seenCalls.add(block.id);
      if (block.type === 'tool_result') {
        assert.ok(seenCalls.has(block.callId), `孤立工具结果: ${block.callId}`);
      }
    }
  }
  assert.equal(session.view().messages.length, 16);
});

test('相同 seq 与裁剪点命中缓存，只发一次 compacted 事件', async () => {
  const { harness, events } = createTestKernel();
  await loadPlugin(
    harness,
    createContextBudgetPlugin({ maxInputTokens: 100, keepRecentMessages: 4 }),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  const messages: Message[] = Array.from({ length: 12 }, (_, index) =>
    index % 2 === 0
      ? { role: 'user', blocks: [{ type: 'text', text: `${index}:${LONG}` }] }
      : { role: 'assistant', blocks: [{ type: 'text', text: `${index}:${LONG}` }] },
  );
  const makeDraft = (): ContextDraft => ({
    system: [],
    messages: messages.map((message) => ({ ...message, blocks: [...message.blocks] })),
    tools: [],
    cwd: '/work',
  });

  const hookCtx = { sessionId: session.id, log: silentLogger };
  const first = makeDraft();
  await harness.hooks.run('context.build', { draft: first, model: 'scripted/model' }, hookCtx);
  const second = makeDraft();
  await harness.hooks.run('context.build', { draft: second, model: 'scripted/model' }, hookCtx);

  assert.ok(first.system.some((section) => section.id === 'context.budget.summary'));
  assert.ok(second.system.some((section) => section.id === 'context.budget.summary'));
  assert.equal(first.messages.length, 5);
  assert.equal(second.messages.length, 5);
  assert.equal(events.filter((event) => event.type === COMPACTED_EVENT).length, 1);
});
