import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applySessionEvent,
  buildTimeline,
  createSessionState,
  mergeSessionSummaries,
  setPendingApproval,
  type ClientSessionState,
  type SessionEvent,
} from '@once/desktop/client';
import { diffLines, formatJson, sessionTitle, statusLabel } from '@once/plugin-ui-default';

function started(text: string): SessionEvent {
  return { type: 'turn.started', sessionId: 's1', turnId: 't1', input: { text } };
}

test('事件折叠：用户消息、流式文本、工具结果与 turn 结束', () => {
  let state = createSessionState({ id: 's1' });
  state = applySessionEvent(state, started('hello'));
  assert.equal(state.status, 'running');
  assert.equal(state.messages.length, 1);
  assert.deepEqual(state.messages[0], {
    role: 'user',
    blocks: [{ type: 'text', text: 'hello' }],
  });

  state = applySessionEvent(state, { type: 'text.delta', sessionId: 's1', turnId: 't1', delta: '处理' });
  state = applySessionEvent(state, { type: 'text.delta', sessionId: 's1', turnId: 't1', delta: '中' });
  assert.equal(state.live?.text, '处理中');

  state = applySessionEvent(state, {
    type: 'tool_call.start',
    sessionId: 's1',
    turnId: 't1',
    index: 0,
    id: 'c1',
    name: 'echo',
  });
  state = applySessionEvent(state, {
    type: 'tool_call.delta',
    sessionId: 's1',
    turnId: 't1',
    index: 0,
    id: 'c1',
    json: '{"text":"hi"}',
  });
  state = applySessionEvent(state, {
    type: 'tool.requested',
    sessionId: 's1',
    turnId: 't1',
    call: { id: 'c1', name: 'echo', input: { text: 'hi' } },
  });
  assert.equal(state.live?.tools[0]?.status, 'requested');
  assert.equal(state.live?.tools[0]?.inputJson, '{"text":"hi"}');

  state = applySessionEvent(state, {
    type: 'tool.decided',
    sessionId: 's1',
    turnId: 't1',
    callId: 'c1',
    decision: { action: 'allow' },
  });
  assert.equal(state.live?.tools[0]?.status, 'running');

  state = applySessionEvent(state, {
    type: 'message.committed',
    sessionId: 's1',
    turnId: 't1',
    message: { role: 'assistant', blocks: [{ type: 'tool_call', id: 'c1', name: 'echo', input: { text: 'hi' } }] },
  });
  assert.equal(state.live?.text, '');
  assert.equal(state.messages.length, 2);

  state = applySessionEvent(state, {
    type: 'tool.completed',
    sessionId: 's1',
    turnId: 't1',
    callId: 'c1',
    content: 'echo:hi',
    isError: false,
  });
  assert.equal(state.messages.length, 3);
  assert.deepEqual(state.messages[2], {
    role: 'tool',
    blocks: [{ type: 'tool_result', callId: 'c1', content: 'echo:hi' }],
  });
  assert.equal(state.live?.tools[0]?.status, 'done');

  state = applySessionEvent(state, { type: 'turn.finished', sessionId: 's1', turnId: 't1', reason: 'stop' });
  assert.equal(state.status, 'idle');
  assert.equal(state.live, undefined);
});

test('拒绝与中断：decision deny 与 aborted 状态', () => {
  let state = createSessionState({ id: 's1' });
  state = applySessionEvent(state, started('write'));
  state = applySessionEvent(state, {
    type: 'tool_call.start',
    sessionId: 's1',
    turnId: 't1',
    index: 0,
    id: 'c1',
    name: 'write_file',
  });
  state = applySessionEvent(state, {
    type: 'tool.decided',
    sessionId: 's1',
    turnId: 't1',
    callId: 'c1',
    decision: { action: 'deny', reason: '不允许' },
  });
  assert.equal(state.live?.tools[0]?.status, 'error');
  assert.equal(state.live?.tools[0]?.result, '不允许');

  state = applySessionEvent(state, { type: 'turn.finished', sessionId: 's1', turnId: 't1', reason: 'aborted' });
  assert.equal(state.status, 'interrupted');
});

test('按 seq 去重，旧事件被忽略', () => {
  let state = createSessionState({ id: 's1', snapshot: { status: 'idle', seq: 5, messages: [] } });
  state = applySessionEvent(state, {
    type: 'text.delta',
    sessionId: 's1',
    seq: 6,
    turnId: 't1',
    delta: 'a',
  });
  assert.equal(state.live?.text, 'a');
  assert.equal(state.seq, 6);
  state = applySessionEvent(state, {
    type: 'text.delta',
    sessionId: 's1',
    seq: 6,
    turnId: 't1',
    delta: 'b',
  });
  assert.equal(state.live?.text, 'a');
  state = applySessionEvent(state, {
    type: 'text.delta',
    sessionId: 's1',
    seq: 7,
    turnId: 't1',
    delta: 'b',
  });
  assert.equal(state.live?.text, 'ab');
  assert.equal(state.seq, 7);
});

test('session.model.changed 更新当前会话模型', () => {
  let state = createSessionState({ id: 's1', model: 'prov/a' });
  state = applySessionEvent(state, {
    type: 'session.model.changed',
    sessionId: 's1',
    seq: 1,
    model: 'prov/b',
  });
  assert.equal(state.model, 'prov/b');
  state = applySessionEvent(state, {
    type: 'session.model.changed',
    sessionId: 'other',
    model: 'prov/c',
  });
  assert.equal(state.model, 'prov/b');
});

test('忽略其他会话的事件', () => {
  const state = createSessionState({ id: 's1' });
  const next = applySessionEvent(state, {
    type: 'turn.started',
    sessionId: 'other',
    turnId: 't9',
    input: { text: 'x' },
  });
  assert.equal(next, state);
});

test('timeline：工具结果回填工具卡，实时工具卡追加在末尾', () => {
  let state = createSessionState({
    id: 's1',
    snapshot: {
      status: 'idle',
      seq: 4,
      messages: [
        { role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
        { role: 'assistant', blocks: [{ type: 'tool_call', id: 'c1', name: 'echo', input: { text: 'hi' } }] },
        { role: 'tool', blocks: [{ type: 'tool_result', callId: 'c1', content: 'echo:hi' }] },
        { role: 'assistant', blocks: [{ type: 'text', text: '完成' }] },
      ],
    },
  });
  let entries = buildTimeline(state);
  assert.deepEqual(
    entries.map((entry) => entry.kind),
    ['user', 'tool', 'assistant'],
  );
  const tool = entries[1];
  assert.ok(tool && tool.kind === 'tool');
  assert.equal(tool.card.status, 'done');
  assert.equal(tool.card.result, 'echo:hi');
  assert.equal(tool.card.inputJson, '{\n  "text": "hi"\n}');

  state = applySessionEvent(state, started('next'));
  state = applySessionEvent(state, {
    type: 'tool_call.start',
    sessionId: 's1',
    turnId: 't2',
    index: 0,
    id: 'c2',
    name: 'shell',
  });
  state = applySessionEvent(state, {
    type: 'text.delta',
    sessionId: 's1',
    turnId: 't2',
    delta: '执行中…',
  });
  entries = buildTimeline(state);
  const liveTool = entries.find(
    (entry) => entry.kind === 'tool' && entry.card.callId === 'c2',
  );
  assert.ok(liveTool && liveTool.kind === 'tool');
  assert.equal(liveTool.card.status, 'streaming');
  const streaming = entries.find((entry) => entry.kind === 'assistant' && entry.streaming);
  assert.ok(streaming && streaming.kind === 'assistant');
  assert.equal(streaming.text, '执行中…');
});

test('合并会话摘要：落盘延迟时当前会话仍保留在侧栏', () => {
  const listed = [
    { id: 'a', cwd: '/a', model: 'm', createdAt: 1, updatedAt: 2_000 },
  ];
  const merged = mergeSessionSummaries(
    listed,
    { id: 'b', cwd: '/b', model: 'm' },
    [],
    1_000,
  );
  assert.deepEqual(
    merged.map((item) => item.id),
    ['a', 'b'],
  );
  assert.equal(merged[1]?.updatedAt, 1_000);

  const previous = [
    { id: 'b', cwd: '/b', model: 'm', createdAt: 10, updatedAt: 900 },
  ];
  const kept = mergeSessionSummaries(listed, { id: 'b', cwd: '/b', model: 'm' }, previous, 5_000);
  assert.equal(kept.find((item) => item.id === 'b')?.updatedAt, 900);

  const complete = mergeSessionSummaries(
    [...listed, { id: 'b', cwd: '/b', model: 'm', createdAt: 10, updatedAt: 3_000 }],
    { id: 'b', cwd: '/b', model: 'm' },
    [],
    5_000,
  );
  assert.equal(complete.filter((item) => item.id === 'b').length, 1);
  assert.deepEqual(complete.map((item) => item.id), ['b', 'a']);
});

test('审批快照可设置与清除', () => {
  let state = createSessionState({ id: 's1' });
  const approval = {
    requestId: 'a1',
    turnId: 't1',
    callId: 'c1',
    tool: { name: 'write_file' },
    input: { path: 'a.txt' },
  };
  state = setPendingApproval(state, approval);
  assert.equal(state.pendingApproval?.requestId, 'a1');
  state = setPendingApproval(state, undefined);
  assert.equal(state.pendingApproval, undefined);
});

test('展示辅助：diff 分色、JSON、标题与状态', () => {
  const lines = diffLines('--- a/x\n+++ b/x\n@@ -0,0 +1 @@\n+hello\n-old\n ctx');
  assert.deepEqual(
    lines.map((line) => line.kind),
    ['meta', 'meta', 'hunk', 'add', 'del', 'ctx'],
  );
  assert.equal(formatJson({ a: 1 }), '{\n  "a": 1\n}');
  assert.equal(
    sessionTitle({ id: 'session-1', cwd: '/work/project', model: 'm', createdAt: 0, updatedAt: 0 }),
    'project',
  );
  assert.equal(statusLabel('running', false), '运行中');
  assert.equal(statusLabel('interrupted', false), '已中断');
  assert.equal(statusLabel(undefined, false), '空闲');
});

test('快照初始化保留消息与 pendingApproval', () => {
  const state: ClientSessionState = createSessionState({
    id: 's1',
    cwd: '/work',
    model: 'mock/scripted',
    snapshot: {
      status: 'running',
      seq: 7,
      messages: [{ role: 'user', blocks: [{ type: 'text', text: 'hi' }] }],
      pendingApproval: {
        requestId: 'a1',
        turnId: 't1',
        callId: 'c1',
        tool: { name: 'shell' },
        input: {},
      },
    },
  });
  assert.equal(state.status, 'running');
  assert.equal(state.seq, 7);
  assert.equal(state.messages.length, 1);
  assert.equal(state.pendingApproval?.requestId, 'a1');
});
