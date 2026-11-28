import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dispatchCalls,
  silentLogger,
  type ApprovalHandler,
  type ApprovalRequest,
  type DispatchContext,
  type ToolSpec,
} from '@once/kernel';
import { createTestKernel, loadPlugin, testTool, toolsPlugin } from './helpers.ts';

const allowAll: ApprovalHandler = async () => ({ allowed: true, scope: 'once' });

function context(whitelist: readonly ToolSpec[], signal = new AbortController().signal): DispatchContext {
  return {
    sessionId: 's1',
    turnId: 't1',
    cwd: '/work',
    signal,
    whitelist,
    log: silentLogger,
  };
}

test('白名单里声明但注册表已无此工具时返回 tool_unavailable', async () => {
  const { harness } = createTestKernel();
  const spec: ToolSpec = {
    name: 'ghost',
    description: '已卸载的工具',
    inputSchema: { type: 'object' },
  };
  const outcomes = await dispatchCalls(
    {
      registry: harness.registry,
      hooks: harness.hooks,
      emit: (event) => harness.events.emit(event),
      limits: harness.limits,
      approve: allowAll,
    },
    [{ id: 'c1', name: 'ghost', input: {} }],
    context([spec]),
  );

  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0]?.result.isError, true);
  assert.match(outcomes[0]?.result.content ?? '', /tool_unavailable/);
});

test('只读并行受 maxParallelTools 限制', async () => {
  const { harness } = createTestKernel({ limits: { maxParallelTools: 2 } });
  let active = 0;
  let maxActive = 0;
  const tools = ['r1', 'r2', 'r3', 'r4'].map((name) =>
    testTool({
      name,
      readOnly: true,
      execute: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active--;
        return { content: name };
      },
    }),
  );
  await loadPlugin(harness, toolsPlugin('tools', tools));

  const specs = harness.registry.listTools();
  const outcomes = await dispatchCalls(
    {
      registry: harness.registry,
      hooks: harness.hooks,
      emit: (event) => harness.events.emit(event),
      limits: harness.limits,
      approve: allowAll,
    },
    tools.map((tool, index) => ({ id: `c${index}`, name: tool.name, input: { value: 'x' } })),
    context(specs),
  );

  assert.equal(outcomes.length, 4);
  assert.equal(maxActive, 2);
  assert.deepEqual(
    outcomes.map((outcome) => outcome.result.content),
    ['r1', 'r2', 'r3', 'r4'],
  );
});

test('preview 抛错不阻塞审批与执行', async () => {
  const { harness } = createTestKernel();
  const approvals: ApprovalRequest[] = [];
  const approve: ApprovalHandler = async (request) => {
    approvals.push(request);
    return { allowed: true, scope: 'once' };
  };
  await loadPlugin(
    harness,
    toolsPlugin('tools', [
      testTool({
        name: 'writer',
        readOnly: false,
        preview: async () => {
          throw new Error('preview boom');
        },
      }),
    ]),
  );
  const outcomes = await dispatchCalls(
    {
      registry: harness.registry,
      hooks: harness.hooks,
      emit: (event) => harness.events.emit(event),
      limits: harness.limits,
      approve,
    },
    [{ id: 'c1', name: 'writer', input: { value: 'x' } }],
    context(harness.registry.listTools()),
  );

  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.preview, undefined);
  assert.equal(outcomes[0]?.result.isError, undefined);
  assert.equal(outcomes[0]?.executed, true);
});

test('已取消的 signal 不执行工具', async () => {
  const { harness } = createTestKernel();
  let executed = 0;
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
  const controller = new AbortController();
  controller.abort();
  const outcomes = await dispatchCalls(
    {
      registry: harness.registry,
      hooks: harness.hooks,
      emit: (event) => harness.events.emit(event),
      limits: harness.limits,
      approve: allowAll,
    },
    [{ id: 'c1', name: 'echo', input: { value: 'x' } }],
    context(harness.registry.listTools(), controller.signal),
  );

  assert.equal(executed, 0);
  assert.match(outcomes[0]?.result.content ?? '', /aborted/);
});
