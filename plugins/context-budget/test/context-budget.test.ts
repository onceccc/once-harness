import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatRequest, ContextDraft, Message, Provider } from '@once/plugin-sdk';
import { silentLogger } from '@once/plugin-sdk';
import {
  COMPACTED_EVENT,
  compressDraftAsync,
  createContextBudgetPlugin,
  createModelSummarizer,
  DEFAULT_CONTEXT_BUDGET,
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

test('模型摘要器摊平消息、限制输入并收集流式文本', async () => {
  const requests: ChatRequest[] = [];
  const provider: Provider = {
    id: 'prov',
    listModels: () => [
      { id: 'model', contextWindow: 1000, maxOutputTokens: 100, supportsTools: true },
    ],
    async *stream(request) {
      requests.push(request);
      yield { type: 'text', index: 0, delta: '摘要' };
      yield { type: 'text', index: 0, delta: '-A' };
      yield { type: 'finish', reason: 'stop' };
    },
  };
  const summarize = createModelSummarizer(
    () => ({ provider, modelId: 'model', owner: 'prov' }),
    { maxInputChars: 50 },
  );
  const summary = await summarize({
    model: 'prov/model',
    messages: [{ role: 'user', blocks: [{ type: 'text', text: 'x'.repeat(200) }] }],
    maxChars: 500,
  });
  assert.equal(summary, '摘要-A');
  const request = requests[0];
  assert.ok(request?.system.some((section) => section.id === 'context.budget.summarizer'));
  const prompt = request?.messages[0]?.blocks[0];
  assert.ok(prompt && prompt.type === 'text');
  if (prompt?.type === 'text') {
    assert.ok(!prompt.text.includes('x'.repeat(51)), '输入应被 maxInputChars 截断');
  }
});

test('摘要器在解析失败、超时或空输出时返回 undefined', async () => {
  const missing = createModelSummarizer(() => undefined);
  assert.equal(
    await missing({
      model: 'x/y',
      messages: [{ role: 'user', blocks: [{ type: 'text', text: 'hi' }] }],
      maxChars: 100,
    }),
    undefined,
  );

  const hanging: Provider = {
    id: 'prov',
    listModels: () => [],
    async *stream(_request, signal) {
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  };
  const timed = createModelSummarizer(() => ({ provider: hanging, modelId: 'm', owner: 'prov' }), {
    timeoutMs: 20,
  });
  const started = Date.now();
  const result = await timed({
    model: 'prov/m',
    messages: [{ role: 'user', blocks: [{ type: 'text', text: 'hi' }] }],
    maxChars: 100,
  });
  assert.equal(result, undefined);
  assert.ok(Date.now() - started < 1000, '超时不应拖住压缩');
});

test('model 模式用当前 Provider 生成摘要并写入 system', async () => {
  const { harness, events } = createTestKernel();
  const script = summaryProvider('ok');
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    createContextBudgetPlugin({ maxInputTokens: 120, keepRecentMessages: 2, summarizer: 'model' }),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'prov/model' });
  for (let index = 0; index < 3; index++) await session.run(`${index}:${LONG}`);

  assert.ok(script.summaryCalls() >= 1);
  const engines = compactedEngines(events);
  assert.ok(engines.includes('model'));
  const last = script.requests.at(-1);
  assert.ok(last?.system.some((section) => section.text.includes('MODEL-SUMMARY')));
});

test('模型摘要失败时回退提取式，turn 不受影响', async () => {
  const { harness, events } = createTestKernel();
  const script = summaryProvider('throw');
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    createContextBudgetPlugin({ maxInputTokens: 120, keepRecentMessages: 2, summarizer: 'model' }),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'prov/model' });
  const result = await session.run(`0:${LONG}`);
  assert.equal(result.reason, 'stop');
  for (let index = 1; index < 3; index++) {
    assert.equal((await session.run(`${index}:${LONG}`)).reason, 'stop');
  }
  const engines = compactedEngines(events);
  assert.ok(engines.length >= 1);
  assert.ok(engines.every((engine) => engine === 'extractive'));
});

test('模型摘要按 seq/裁剪点缓存，且受每会话调用上限约束', async () => {
  const config = {
    ...DEFAULT_CONTEXT_BUDGET,
    maxInputTokens: 10,
    keepRecentMessages: 2,
    summarizer: 'model' as const,
    maxModelCallsPerSession: 1,
  };
  const draft = (): ContextDraft => ({
    system: [],
    messages: Array.from({ length: 12 }, (_, index) =>
      index % 2 === 0
        ? { role: 'user', blocks: [{ type: 'text', text: `${index}:${LONG}` }] }
        : { role: 'assistant', blocks: [{ type: 'text', text: `${index}:${LONG}` }] },
    ) as Message[],
    tools: [],
    cwd: '/work',
  });

  let calls = 0;
  const summarize = async (): Promise<string> => {
    calls += 1;
    return 'MODEL-SUMMARY';
  };
  const state: { cache?: import('@once/plugin-context-budget').CacheEntry; modelCalls: number } = {
    modelCalls: 0,
  };

  const first = await compressDraftAsync(draft(), config, 5, state, {
    model: 'prov/model',
    summarize,
  });
  assert.equal(first?.engine, 'model');
  state.cache = first?.cache;

  const cached = await compressDraftAsync(draft(), config, 5, state, {
    model: 'prov/model',
    summarize,
  });
  assert.equal(cached?.cached, true);
  assert.equal(calls, 1);

  const capped = await compressDraftAsync(draft(), config, 6, state, {
    model: 'prov/model',
    summarize,
  });
  assert.equal(capped?.engine, 'extractive');
  assert.equal(calls, 1);
});

function compactedEngines(events: readonly { type: string; data?: unknown }[]): unknown[] {
  return events
    .filter((event) => event.type === COMPACTED_EVENT)
    .map((event) => (event.data as { engine?: unknown } | undefined)?.engine);
}

function summaryProvider(mode: 'ok' | 'throw'): {
  provider: Provider;
  requests: ChatRequest[];
  summaryCalls: () => number;
} {
  const requests: ChatRequest[] = [];
  let calls = 0;
  const provider: Provider = {
    id: 'prov',
    listModels: () => [
      { id: 'model', contextWindow: 1000, maxOutputTokens: 100, supportsTools: true },
    ],
    async *stream(request) {
      requests.push(request);
      if (request.system.some((section) => section.id === 'context.budget.summarizer')) {
        calls += 1;
        if (mode === 'throw') throw new Error('summarizer down');
        yield { type: 'text', index: 0, delta: 'MODEL-SUMMARY' };
      } else {
        yield { type: 'text', index: 0, delta: 'ok' };
      }
      yield { type: 'finish', reason: 'stop' };
    },
  };
  return { provider, requests, summaryCalls: () => calls };
}
