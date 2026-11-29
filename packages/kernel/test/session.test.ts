import test from 'node:test';
import assert from 'node:assert/strict';
import type { HarnessEvent, StoredEvent } from '@once/kernel';
import {
  createScriptedProvider,
  createTestKernel,
  durableEvents,
  loadPlugin,
  providerPlugin,
  testTool,
  toolsPlugin,
} from './helpers.ts';

test('持久化事件重放能还原完全一致的消息历史，并可继续对话', async () => {
  const first = createTestKernel();
  const script = createScriptedProvider([
    { toolCalls: [{ id: 'c1', name: 'echo', input: { value: 'hi' } }] },
    { text: '第一轮完成' },
  ]);
  await loadPlugin(first.harness, providerPlugin('prov1', script.provider));
  await loadPlugin(first.harness, toolsPlugin('tools1', [testTool({ name: 'echo' })]));

  const session = await first.harness.createSession({
    id: 'sess-1',
    cwd: '/work',
    model: 'scripted/model',
  });
  await session.run('hello');
  const durable = durableEvents(first.events);
  assert.ok(durable.length > 0);

  const second = createTestKernel();
  const script2 = createScriptedProvider([{ text: '恢复后的回答' }]);
  await loadPlugin(second.harness, providerPlugin('prov2', script2.provider));
  await loadPlugin(second.harness, toolsPlugin('tools2', [testTool({ name: 'echo' })]));

  const replayed = await second.harness.replaySession(durable, {});
  assert.deepEqual(replayed.view().messages, session.view().messages);
  assert.equal(replayed.view().status, 'idle');
  assert.equal(replayed.lastSeq(), session.lastSeq());

  const previousSeq = replayed.lastSeq();
  const result = await replayed.run('继续');
  assert.equal(result.reason, 'stop');
  assert.ok(replayed.lastSeq() > previousSeq);
  assert.equal(replayed.view().messages.length, session.view().messages.length + 2);
});

test('session.model.changed 持久化并在重放中还原模型', async () => {
  const first = createTestKernel();
  const session = await first.harness.createSession({
    id: 'sess-model',
    cwd: '/work',
    model: 'prov/a',
  });
  assert.equal(first.harness.setSessionModel('sess-model', 'prov/b'), 'prov/b');
  assert.equal(session.view().model, 'prov/b');
  const durable = durableEvents(first.events);
  assert.ok(
    durable.some(
      (event) => event.type === 'session.model.changed' && event.model === 'prov/b',
    ),
  );

  const second = createTestKernel();
  const replayed = await second.harness.replaySession(durable, {});
  assert.equal(replayed.view().model, 'prov/b');

  assert.throws(() => second.harness.setSessionModel('sess-model', ''), /模型不能为空/);
  assert.throws(() => second.harness.setSessionModel('missing', 'prov/c'), /未知会话/);
});

test('半截 turn 在重放时被修复为错误结果，未知事件被忽略', async () => {
  const { harness } = createTestKernel();
  const events: StoredEvent[] = [
    {
      type: 'session.created',
      seq: 1,
      at: 1,
      sessionId: 's1',
      durable: true,
      cwd: '/work',
      model: 'scripted/model',
      harnessVersion: 'test',
      plugins: [],
    },
    {
      type: 'turn.started',
      seq: 2,
      at: 2,
      sessionId: 's1',
      turnId: 't1',
      durable: true,
      input: { text: '执行工具' },
    },
    {
      type: 'message.committed',
      seq: 3,
      at: 3,
      sessionId: 's1',
      turnId: 't1',
      durable: true,
      message: {
        role: 'assistant',
        blocks: [
          {
            type: 'tool_call',
            id: 'c1',
            name: 'echo',
            input: { value: 'x' },
          },
        ],
      },
    },
    {
      seq: 4,
      at: 4,
      sessionId: 's1',
      durable: true,
      type: 'future.event',
      payload: { ignored: true },
    } as unknown as StoredEvent,
  ];

  const handle = await harness.replaySession(events, {});
  const view = handle.view();
  assert.equal(view.status, 'interrupted');
  assert.equal(view.messages.length, 3);
  const repaired = view.messages[2];
  assert.equal(repaired?.role, 'tool');
  const block = repaired?.blocks[0];
  assert.equal(block?.type, 'tool_result');
  if (block?.type === 'tool_result') {
    assert.equal(block.callId, 'c1');
    assert.equal(block.isError, true);
    assert.match(block.content, /工具执行前中断/);
  }

  const script = createScriptedProvider([{ text: '修复后继续' }]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(harness, toolsPlugin('tools', [testTool({ name: 'echo' })]));
  const result = await handle.run('继续');
  assert.equal(result.reason, 'stop');
  const messages = handle.view().messages;
  assert.equal(messages.length, 5);
  assert.equal(messages[4]?.role, 'assistant');
});

test('缺失 session.created 且无 fallback 时拒绝重放', async () => {
  const { harness } = createTestKernel();
  await assert.rejects(harness.replaySession([], {}), /session\.created/);
});

test('aborted 结束的 turn 重放后标记为 interrupted', async () => {
  const { harness } = createTestKernel();
  const events: StoredEvent[] = [
    {
      type: 'session.created',
      seq: 1,
      at: 1,
      sessionId: 's1',
      durable: true,
      cwd: '/work',
      model: 'scripted/model',
      harnessVersion: 'test',
      plugins: [],
    },
    {
      type: 'turn.started',
      seq: 2,
      at: 2,
      sessionId: 's1',
      turnId: 't1',
      durable: true,
      input: { text: 'hi' },
    },
    {
      type: 'turn.finished',
      seq: 3,
      at: 3,
      sessionId: 's1',
      turnId: 't1',
      durable: true,
      reason: 'aborted',
    },
  ];
  const handle = await harness.replaySession(events, {});
  assert.equal(handle.view().status, 'interrupted');
  assert.equal(handle.view().messages.length, 1);
});

test('重放按 seq 排序，不依赖日志传入顺序', async () => {
  const { harness } = createTestKernel();
  const created: HarnessEvent = {
    type: 'session.created',
    seq: 1,
    at: 1,
    sessionId: 's1',
    durable: true,
    cwd: '/work',
    model: 'scripted/model',
    harnessVersion: 'test',
    plugins: [],
  };
  const started: HarnessEvent = {
    type: 'turn.started',
    seq: 2,
    at: 2,
    sessionId: 's1',
    turnId: 't1',
    durable: true,
    input: { text: 'hi' },
  };
  const handle = await harness.replaySession([started, created], {});
  assert.equal(handle.view().messages.length, 1);
  assert.equal(handle.view().messages[0]?.role, 'user');
});

test('多个未完成工具调用都补上错误结果', async () => {
  const { harness } = createTestKernel();
  const message: HarnessEvent = {
    type: 'message.committed',
    seq: 2,
    at: 2,
    sessionId: 's1',
    turnId: 't1',
    durable: true,
    message: {
      role: 'assistant',
      blocks: [
        { type: 'tool_call', id: 'c1', name: 'a', input: {} },
        { type: 'tool_call', id: 'c2', name: 'b', input: {} },
      ],
    },
  };
  const events: StoredEvent[] = [
    {
      type: 'session.created',
      seq: 1,
      at: 1,
      sessionId: 's1',
      durable: true,
      cwd: '/work',
      model: 'scripted/model',
      harnessVersion: 'test',
      plugins: [],
    },
    {
      type: 'turn.started',
      seq: 1,
      at: 1,
      sessionId: 's1',
      turnId: 't1',
      durable: true,
      input: { text: 'hi' },
    },
    { ...message, seq: 3 },
  ];
  const handle = await harness.replaySession(events, {});
  const view = handle.view();
  assert.equal(view.status, 'interrupted');
  assert.equal(view.messages.filter((item) => item.role === 'tool').length, 2);
});

test('重放只折叠目标会话的事件，混入其它会话也不会串历史', async () => {
  const { harness } = createTestKernel();
  const events: StoredEvent[] = [
    {
      type: 'session.created',
      seq: 1,
      at: 1,
      sessionId: 's1',
      durable: true,
      cwd: '/work',
      model: 'scripted/model',
      harnessVersion: 'test',
      plugins: [],
    },
    {
      type: 'turn.started',
      seq: 2,
      at: 2,
      sessionId: 's1',
      turnId: 't1',
      durable: true,
      input: { text: '属于 s1' },
    },
    {
      type: 'session.created',
      seq: 1,
      at: 1,
      sessionId: 's2',
      durable: true,
      cwd: '/other',
      model: 'scripted/model',
      harnessVersion: 'test',
      plugins: [],
    },
    {
      type: 'turn.started',
      seq: 2,
      at: 2,
      sessionId: 's2',
      turnId: 't2',
      durable: true,
      input: { text: '属于 s2' },
    },
  ];
  const handle = await harness.replaySession(events, { id: 's1', cwd: '/work', model: 'scripted/model' });
  assert.equal(handle.view().id, 's1');
  assert.equal(handle.view().cwd, '/work');
  assert.equal(handle.view().messages.length, 1);
  const block = handle.view().messages[0]?.blocks[0];
  assert.equal(block?.type, 'text');
  if (block?.type === 'text') assert.equal(block.text, '属于 s1');
});
