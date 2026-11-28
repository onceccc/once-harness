import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HookBus,
  silentLogger,
  type HookContext,
  type HookMap,
  type SessionView,
  type ToolSpec,
} from '@once/kernel';

const ctx: HookContext = { sessionId: 's1', log: silentLogger };

const view: SessionView = {
  id: 's1',
  cwd: '/work',
  model: 'scripted/model',
  messages: [],
  status: 'idle',
};

const toolSpec: ToolSpec = {
  name: 'test_tool',
  description: '测试工具',
  inputSchema: { type: 'object' },
};

const beforePayload: HookMap['tool.before'] = {
  call: { id: 'c1', name: 'test_tool', input: {} },
  tool: toolSpec,
};

test('观察型钩子按 priority 升序、同优先级按注册顺序执行', async () => {
  const bus = new HookBus();
  const order: string[] = [];
  bus.register('a', 'turn.start', () => void order.push('a-10'), { priority: 10 });
  bus.register('b', 'turn.start', () => void order.push('b-0-first'));
  bus.register('c', 'turn.start', () => void order.push('c-0-second'));
  bus.register('d', 'turn.start', () => void order.push('d-5'), { priority: 5 });

  await bus.run(
    'turn.start',
    { session: view, turnId: 't1', input: { text: 'hi' } },
    ctx,
  );
  assert.deepEqual(order, ['b-0-first', 'c-0-second', 'd-5', 'a-10']);
});

test('tool.before 聚合为 deny > ask > allow', async () => {
  const bus = new HookBus();
  bus.register('allow', 'tool.before', () => ({ action: 'allow' }));
  bus.register('ask', 'tool.before', () => ({ action: 'ask', reason: '确认' }));
  bus.register('void', 'tool.before', () => undefined);

  let outcome = await bus.decideToolBefore(beforePayload, ctx);
  assert.equal(outcome.decision.action, 'ask');
  assert.equal(outcome.source, 'hook');

  bus.register('deny', 'tool.before', () => ({ action: 'deny', reason: '禁止' }));
  outcome = await bus.decideToolBefore(beforePayload, ctx);
  assert.equal(outcome.decision.action, 'deny');
});

test('没有策略时默认 ask', async () => {
  const bus = new HookBus();
  const outcome = await bus.decideToolBefore(beforePayload, ctx);
  assert.deepEqual(outcome, {
    decision: { action: 'ask', reason: '没有策略插件作出判定' },
    source: 'default',
  });
});

test('决策型钩子异常时 fail-closed', async () => {
  const bus = new HookBus();
  bus.register('broken', 'tool.before', () => {
    throw new Error('boom');
  });
  bus.register('allow', 'tool.before', () => ({ action: 'allow' }));

  const outcome = await bus.decideToolBefore(beforePayload, ctx);
  assert.equal(outcome.decision.action, 'deny');
  assert.match(outcome.decision.reason ?? '', /策略插件异常/);
});

test('观察型钩子异常只记日志，不阻断后续钩子', async () => {
  const bus = new HookBus();
  const seen: string[] = [];
  bus.register('broken', 'turn.end', () => {
    throw new Error('boom');
  });
  bus.register('ok', 'turn.end', () => void seen.push('ok'));

  await bus.run(
    'turn.end',
    { session: view, turnId: 't1', reason: 'stop' },
    ctx,
  );
  assert.deepEqual(seen, ['ok']);
});

test('暂存注册在 commit 前不可见，rollback 丢弃', async () => {
  const bus = new HookBus();
  let calls = 0;
  bus.beginStaging('p1');
  bus.register('p1', 'turn.start', () => void calls++);

  await bus.run('turn.start', { session: view, turnId: 't1', input: { text: 'a' } }, ctx);
  assert.equal(calls, 0);

  bus.commit('p1');
  await bus.run('turn.start', { session: view, turnId: 't1', input: { text: 'a' } }, ctx);
  assert.equal(calls, 1);

  bus.beginStaging('p2');
  bus.register('p2', 'turn.start', () => void calls++);
  bus.rollback('p2');
  await bus.run('turn.start', { session: view, turnId: 't1', input: { text: 'a' } }, ctx);
  // 只有已提交的 p1 再次执行；p2 的暂存注册没有生效。
  assert.equal(calls, 2);
});

test('卸载与暂停插件会立即停止其钩子参与', async () => {
  const bus = new HookBus();
  let calls = 0;
  bus.register('p1', 'turn.start', () => void calls++);

  bus.suspendOwner('p1', true);
  await bus.run('turn.start', { session: view, turnId: 't1', input: { text: 'a' } }, ctx);
  assert.equal(calls, 0);

  bus.suspendOwner('p1', false);
  await bus.run('turn.start', { session: view, turnId: 't1', input: { text: 'a' } }, ctx);
  assert.equal(calls, 1);

  bus.revokeOwner('p1');
  await bus.run('turn.start', { session: view, turnId: 't1', input: { text: 'a' } }, ctx);
  assert.equal(calls, 1);
});

test('注册返回的取消函数可以移除单个钩子', async () => {
  const bus = new HookBus();
  let calls = 0;
  const off = bus.register('p1', 'turn.start', () => void calls++);
  off();
  await bus.run('turn.start', { session: view, turnId: 't1', input: { text: 'a' } }, ctx);
  assert.equal(calls, 0);
});
