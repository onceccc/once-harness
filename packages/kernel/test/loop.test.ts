import test from 'node:test';
import assert from 'node:assert/strict';
import { HarnessError } from '@once/kernel';
import {
  createScriptedProvider,
  createTestKernel,
  eventsOfType,
  loadPlugin,
  makePlugin,
  providerPlugin,
  testTool,
  toolsPlugin,
  waitFor,
} from './helpers.ts';

test('正常闭环：文本 → 工具 → 回灌 → 最终文本', async () => {
  const { harness, events, approvals } = createTestKernel();
  const script = createScriptedProvider([
    {
      toolCalls: [{ id: 'c1', name: 'echo', input: { value: 'hi' } }],
      usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
    },
    { text: '最终答案', usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 } },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(harness, toolsPlugin('tools', [testTool({ name: 'echo' })]));
  await loadPlugin(
    harness,
    makePlugin('prompt', (ctx) => {
      ctx.on('context.build', ({ draft }) => {
        draft.system.push({ id: 'sys', text: 'be useful' });
      });
    }),
  );

  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  const result = await session.run('hello');

  assert.equal(result.reason, 'stop');
  assert.equal(script.calls.length, 2);
  assert.deepEqual(script.calls[0]?.system, [{ id: 'sys', text: 'be useful' }]);
  assert.deepEqual(script.calls[0]?.tools.map((tool) => tool.name), ['echo']);
  assert.deepEqual(script.calls[1]?.messages.map((message) => message.role), [
    'user',
    'assistant',
    'tool',
  ]);
  assert.equal(result.usage?.totalTokens, 20);
  assert.equal(approvals.length, 1);

  const view = session.view();
  assert.equal(view.status, 'idle');
  assert.equal(view.messages.length, 4);
  assert.deepEqual(view.messages[0], {
    role: 'user',
    blocks: [{ type: 'text', text: 'hello' }],
  });
  assert.equal(view.messages[1]?.role, 'assistant');
  assert.equal(view.messages[1]?.blocks[0]?.type, 'tool_call');
  assert.equal(view.messages[2]?.role, 'tool');
  assert.deepEqual(view.messages[3], {
    role: 'assistant',
    blocks: [{ type: 'text', text: '最终答案' }],
  });

  const decisions = eventsOfType(events, 'tool.decided');
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0]?.decision.action, 'ask');
  assert.equal(decisions[0]?.source, 'default');
  assert.equal(eventsOfType(events, 'tool.completed').length, 1);
  assert.ok(eventsOfType(events, 'text.delta').length >= 2);
  assert.equal(eventsOfType(events, 'turn.finished')[0]?.reason, 'stop');
});

test('工具抛异常转成结构化错误回灌，turn 继续', async () => {
  const { harness } = createTestKernel();
  const script = createScriptedProvider([
    { toolCalls: [{ id: 'c1', name: 'boom', input: { value: 'x' } }] },
    { text: '已处理错误' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    toolsPlugin('tools', [
      testTool({
        name: 'boom',
        execute: async () => {
          throw new Error('disk full');
        },
      }),
    ]),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  const result = await session.run('go');

  assert.equal(result.reason, 'stop');
  const toolBlock = session.view().messages[2]?.blocks[0];
  assert.equal(toolBlock?.type, 'tool_result');
  if (toolBlock?.type === 'tool_result') {
    assert.equal(toolBlock.isError, true);
    assert.match(toolBlock.content, /tool_error/);
    assert.match(toolBlock.content, /disk full/);
  }
});

test('工具参数 JSON 非法与 schema 校验失败都不执行工具', async () => {
  const { harness } = createTestKernel();
  let executed = 0;
  const script = createScriptedProvider([
    { toolCalls: [{ name: 'echo', rawJson: '{"value":' }] },
    { toolCalls: [{ name: 'echo', input: { value: 42 } }] },
    { text: '结束' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    toolsPlugin('tools', [
      testTool({
        name: 'echo',
        execute: async () => {
          executed++;
          return { content: 'ok' };
        },
      }),
    ]),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  const result = await session.run('go');

  assert.equal(result.reason, 'stop');
  assert.equal(executed, 0);
  const toolBlocks = session
    .view()
    .messages.flatMap((message) => message.blocks)
    .filter((block) => block.type === 'tool_result');
  assert.equal(toolBlocks.length, 2);
  assert.match(toolBlocks[0]?.content ?? '', /invalid_json/);
  assert.match(toolBlocks[1]?.content ?? '', /invalid_input/);
});

test('白名单外的工具被拒绝，策略过滤是真正的过滤', async () => {
  const { harness } = createTestKernel();
  let executed = 0;
  const script = createScriptedProvider([
    { toolCalls: [{ name: 'secret', input: { value: 'x' } }] },
    { text: '结束' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    toolsPlugin('tools', [
      testTool({
        name: 'secret',
        execute: async () => {
          executed++;
          return { content: 'leaked' };
        },
      }),
    ]),
  );
  await loadPlugin(
    harness,
    makePlugin('policy', (ctx) => {
      ctx.on('context.build', ({ draft }) => {
        draft.tools = draft.tools.filter((tool) => tool.name !== 'secret');
      });
    }),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  await session.run('go');

  assert.equal(executed, 0);
  const block = session.view().messages[2]?.blocks[0];
  assert.equal(block?.type, 'tool_result');
  if (block?.type === 'tool_result') assert.match(block.content, /tool_not_allowed/);
});

test('策略 deny 直接拒绝，不进入审批', async () => {
  const { harness, approvals } = createTestKernel();
  let executed = 0;
  const script = createScriptedProvider([
    { toolCalls: [{ name: 'echo', input: { value: 'x' } }] },
    { text: '结束' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    toolsPlugin('tools', [
      testTool({
        name: 'echo',
        execute: async () => {
          executed++;
          return { content: 'ok' };
        },
      }),
    ]),
  );
  await loadPlugin(
    harness,
    makePlugin('policy', (ctx) => {
      ctx.on('tool.before', () => ({ action: 'deny', reason: '策略禁止' }));
    }),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  await session.run('go');

  assert.equal(executed, 0);
  assert.equal(approvals.length, 0);
  const block = session.view().messages[2]?.blocks[0];
  assert.equal(block?.type, 'tool_result');
  if (block?.type === 'tool_result') {
    assert.equal(block.isError, true);
    assert.match(block.content, /permission_denied/);
    assert.match(block.content, /策略禁止/);
  }
});

test('审批被拒绝后模型收到结构化错误；审批请求携带 preview', async () => {
  const { harness, approvals } = createTestKernel({
    approve: async () => ({ allowed: false, reason: '不行' }),
  });
  let executed = 0;
  const script = createScriptedProvider([
    { toolCalls: [{ name: 'writer', input: { value: 'x' } }] },
    { text: '结束' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    toolsPlugin('tools', [
      testTool({
        name: 'writer',
        readOnly: false,
        execute: async () => {
          executed++;
          return { content: 'ok' };
        },
        preview: async () => ({ title: '修改文件', detail: '写入 1 行', diff: '+x' }),
      }),
    ]),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  await session.run('go');

  assert.equal(executed, 0);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.preview?.title, '修改文件');
  assert.equal(approvals[0]?.preview?.diff, '+x');
  const block = session.view().messages[2]?.blocks[0];
  assert.equal(block?.type, 'tool_result');
  if (block?.type === 'tool_result') {
    assert.equal(block.isError, true);
    assert.match(block.content, /permission_denied/);
    assert.match(block.content, /不行/);
  }
});

test('审批超时按拒绝处理，不会挂住循环', async () => {
  const { harness } = createTestKernel({
    approve: async () => new Promise<never>(() => undefined),
    limits: { approvalTimeoutMs: 10 },
  });
  const script = createScriptedProvider([
    { toolCalls: [{ name: 'writer', input: { value: 'x' } }] },
    { text: '结束' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    toolsPlugin('tools', [testTool({ name: 'writer', readOnly: false })]),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  const result = await session.run('go');

  assert.equal(result.reason, 'stop');
  const block = session.view().messages[2]?.blocks[0];
  if (block?.type === 'tool_result') assert.match(block.content, /审批超时/);
});

test('审批 scope=session 时，同一 turn 的后续调用不再询问', async () => {
  const { harness, events, approvals } = createTestKernel({
    approve: async () => ({ allowed: true, scope: 'session' }),
  });
  let executed = 0;
  const script = createScriptedProvider([
    {
      toolCalls: [
        { id: 'c1', name: 'writer', input: { value: 'first' } },
        { id: 'c2', name: 'writer', input: { value: 'second' } },
      ],
    },
    { text: '结束' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    toolsPlugin('tools', [
      testTool({
        name: 'writer',
        readOnly: false,
        execute: async () => {
          executed++;
          return { content: 'ok' };
        },
      }),
    ]),
  );
  await loadPlugin(
    harness,
    makePlugin('policy', (ctx) => {
      let granted = false;
      ctx.on('tool.before', () =>
        granted ? { action: 'allow' } : { action: 'ask', reason: '需要授权' },
      );
      ctx.on('approval.resolved', ({ approval }) => {
        if (approval.allowed && approval.scope === 'session') granted = true;
      });
    }),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  await session.run('go');

  assert.equal(executed, 2);
  assert.equal(approvals.length, 1);
  const decisions = eventsOfType(events, 'tool.decided');
  assert.deepEqual(
    decisions.map((event) => event.decision.action),
    ['ask', 'allow'],
  );
});

test('工具超时先 abort 再夺回控制权，结果标记为错误', async () => {
  const { harness } = createTestKernel({ limits: { toolTimeoutMs: 20 } });
  const script = createScriptedProvider([
    { toolCalls: [{ name: 'hang', input: { value: 'x' } }] },
    { text: '结束' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    toolsPlugin('tools', [
      testTool({
        name: 'hang',
        execute: async () => new Promise<never>(() => undefined),
      }),
    ]),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  const result = await session.run('go');

  assert.equal(result.reason, 'stop');
  const block = session.view().messages[2]?.blocks[0];
  assert.equal(block?.type, 'tool_result');
  if (block?.type === 'tool_result') {
    assert.equal(block.isError, true);
    assert.match(block.content, /tool_timeout/);
  }
});

test('工具输出超过预算时截断并标注', async () => {
  const { harness } = createTestKernel({ limits: { maxToolOutputChars: 10 } });
  const script = createScriptedProvider([
    { toolCalls: [{ name: 'big', input: { value: 'x' } }] },
    { text: '结束' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(
    harness,
    toolsPlugin('tools', [
      testTool({
        name: 'big',
        execute: async () => ({ content: 'abcdefghijklmnopqrstuvwxyz' }),
      }),
    ]),
  );
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  await session.run('go');

  const block = session.view().messages[2]?.blocks[0];
  if (block?.type === 'tool_result') {
    assert.match(block.content, /^abcdefghij/);
    assert.match(block.content, /已截断 16 个字符/);
  } else {
    assert.fail('缺少工具结果');
  }
});

test('达到 maxSteps 以 max_steps 结束', async () => {
  const { harness, events } = createTestKernel({ limits: { maxSteps: 2 } });
  const script = createScriptedProvider([
    { toolCalls: [{ name: 'echo', input: { value: '1' } }] },
    { toolCalls: [{ name: 'echo', input: { value: '2' } }] },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(harness, toolsPlugin('tools', [testTool({ name: 'echo' })]));
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  const result = await session.run('go');

  assert.equal(result.reason, 'max_steps');
  assert.equal(script.calls.length, 2);
  assert.equal(eventsOfType(events, 'tool.completed').length, 2);
  assert.equal(session.view().messages.length, 5);
});

test('Provider 异常结束当前 turn，会话保留并可继续', async () => {
  const { harness } = createTestKernel();
  const script = createScriptedProvider([{ error: 'upstream down' }, { text: '恢复了' }]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });

  const failed = await session.run('first');
  assert.equal(failed.reason, 'error');
  assert.match(failed.error ?? '', /upstream down/);
  assert.equal(session.view().status, 'interrupted');
  assert.equal(session.view().messages.length, 1);

  const recovered = await session.run('second');
  assert.equal(recovered.reason, 'stop');
  assert.equal(session.view().status, 'idle');
  assert.equal(session.view().messages.length, 3);
});

test('取消活跃 turn 以 aborted 结束，并能再次提交', async () => {
  const { harness, events } = createTestKernel();
  const script = createScriptedProvider([{ hang: true }, { text: '新 turn' }]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });

  const running = session.run('hi');
  await waitFor(() => script.calls.length === 1, 1000, 'Provider 开始流式输出');
  assert.equal(session.cancel(), true);
  const result = await running;

  assert.equal(result.reason, 'aborted');
  assert.equal(session.view().status, 'interrupted');
  assert.equal(session.cancel(), false);
  assert.equal(eventsOfType(events, 'turn.finished')[0]?.reason, 'aborted');

  const next = await session.run('again');
  assert.equal(next.reason, 'stop');
});

test('同一会话不能并发提交 turn', async () => {
  const { harness } = createTestKernel();
  const script = createScriptedProvider([{ hang: true }]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });

  const running = session.run('hi');
  await waitFor(() => script.calls.length === 1, 1000, 'Provider 开始流式输出');
  await assert.rejects(
    session.run('second'),
    (err: unknown) => err instanceof HarnessError && err.code === 'session_busy',
  );
  session.cancel();
  await running;
});

test('只读工具并行执行，写工具按调用顺序串行，结果仍按原顺序落盘', async () => {
  const { harness, events } = createTestKernel();
  let activeReads = 0;
  let maxReads = 0;
  let activeWrites = 0;
  let maxWrites = 0;
  const writeLog: string[] = [];

  const read = testTool({
    name: 'read',
    readOnly: true,
    execute: async (input) => {
      activeReads++;
      maxReads = Math.max(maxReads, activeReads);
      await sleep(25);
      activeReads--;
      return { content: `read:${String((input as { value: string }).value)}` };
    },
  });
  const write = testTool({
    name: 'write',
    readOnly: false,
    execute: async (input) => {
      const value = String((input as { value: string }).value);
      activeWrites++;
      maxWrites = Math.max(maxWrites, activeWrites);
      writeLog.push(`start:${value}`);
      await sleep(10);
      activeWrites--;
      writeLog.push(`end:${value}`);
      return { content: `write:${value}` };
    },
  });

  const script = createScriptedProvider([
    {
      toolCalls: [
        { id: 'c1', name: 'read', input: { value: '1' } },
        { id: 'c2', name: 'read', input: { value: '2' } },
        { id: 'c3', name: 'write', input: { value: 'a' } },
        { id: 'c4', name: 'write', input: { value: 'b' } },
      ],
    },
    { text: '完成' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(harness, toolsPlugin('tools', [read, write]));

  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  await session.run('go');

  assert.equal(maxReads, 2);
  assert.equal(maxWrites, 1);
  assert.deepEqual(writeLog, ['start:a', 'end:a', 'start:b', 'end:b']);
  const completed = eventsOfType(events, 'tool.completed');
  assert.deepEqual(
    completed.map((event) => event.callId),
    ['c1', 'c2', 'c3', 'c4'],
  );
  assert.deepEqual(
    completed.map((event) => event.content),
    ['read:1', 'read:2', 'write:a', 'write:b'],
  );
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
