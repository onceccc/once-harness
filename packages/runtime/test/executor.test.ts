import assert from 'node:assert/strict';
import test from 'node:test';

import type {
  ApprovalRequest,
  Approver,
  HarnessEvent,
  ShellDescriptor,
  Tool,
  ToolCall,
  ToolContext,
} from '@once-harness/core';
import { DefaultToolExecutor } from '../src/executor.ts';
import { DefaultPolicy } from '../src/policy.ts';
import { ToolRegistry } from '../src/registry.ts';

const shell: ShellDescriptor = {
  platform: 'darwin',
  kind: 'zsh',
  executable: '/bin/zsh',
  buildArgs: (script) => ['-lc', script],
};

function makeTool(name: string, overrides: Partial<Tool> = {}): Tool {
  return {
    spec: {
      name,
      description: `tool ${name}`,
      inputSchema: { type: 'object', properties: {}, required: [] },
    },
    risk: 'safe',
    concurrency: 'exclusive',
    async execute() {
      return { content: `ran:${name}` };
    },
    ...overrides,
  };
}

function makeContext(overrides: Partial<ToolContext> = {}): ToolContext {
  const events: HarnessEvent[] = [];
  return {
    agentId: 'main',
    turnId: 'turn_test',
    cwd: '/tmp',
    shell,
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    ...overrides,
  };
}

function call(id: string, name: string, input: unknown = {}): ToolCall {
  return { id, name, input };
}

function recordingApprover(allow: boolean): { approver: Approver; requests: ApprovalRequest[] } {
  const requests: ApprovalRequest[] = [];
  return {
    requests,
    approver: {
      async request(request) {
        requests.push(request);
        return allow;
      },
    },
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('safe 工具自动放行，不触发审批', async () => {
  const registry = new ToolRegistry();
  registry.register(makeTool('reader', { risk: 'safe' }));

  const { approver, requests } = recordingApprover(false);
  const executor = new DefaultToolExecutor({ registry, approver, policy: new DefaultPolicy() });

  const [result] = await executor.runAll([call('c1', 'reader')], makeContext());

  assert.equal(result?.result.content, 'ran:reader');
  assert.equal(requests.length, 0);
});

test('ask 工具被拒绝时不执行，返回可读原因', async () => {
  let executed = false;
  const registry = new ToolRegistry();
  registry.register(
    makeTool('writer', {
      risk: 'ask',
      async execute() {
        executed = true;
        return { content: 'wrote' };
      },
    }),
  );

  const { approver, requests } = recordingApprover(false);
  const executor = new DefaultToolExecutor({ registry, approver, policy: new DefaultPolicy() });

  const [result] = await executor.runAll([call('c1', 'writer')], makeContext());

  assert.equal(executed, false);
  assert.equal(result?.result.isError, true);
  assert.match(result?.result.content ?? '', /拒绝/);
  assert.equal(requests.length, 1);
});

test('ask 工具被批准后正常执行', async () => {
  const registry = new ToolRegistry();
  registry.register(makeTool('writer', { risk: 'ask' }));

  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({ registry, approver, policy: new DefaultPolicy() });

  const [result] = await executor.runAll([call('c1', 'writer')], makeContext());

  assert.equal(result?.result.isError, undefined);
  assert.equal(result?.result.content, 'ran:writer');
});

test('未知工具返回错误而不是抛异常', async () => {
  const registry = new ToolRegistry();
  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({ registry, approver, policy: new DefaultPolicy() });

  const [result] = await executor.runAll([call('c1', 'ghost')], makeContext());

  assert.equal(result?.result.isError, true);
  assert.match(result?.result.content ?? '', /未知工具/);
});

test('参数不符合 schema 时不执行工具', async () => {
  let executed = false;
  const registry = new ToolRegistry();
  registry.register(
    makeTool('strict', {
      spec: {
        name: 'strict',
        description: '',
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
          additionalProperties: false,
        },
      },
      async execute() {
        executed = true;
        return { content: 'ok' };
      },
    }),
  );

  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({ registry, approver, policy: new DefaultPolicy() });

  const [result] = await executor.runAll([call('c1', 'strict', {})], makeContext());

  assert.equal(executed, false);
  assert.equal(result?.result.isError, true);
  assert.match(result?.result.content ?? '', /path/);
});

test('parallel 工具并发执行，耗时接近单次而非累加', async () => {
  const registry = new ToolRegistry();
  registry.register(
    makeTool('slow', {
      concurrency: 'parallel',
      async execute() {
        await sleep(80);
        return { content: 'ok' };
      },
    }),
  );

  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({ registry, approver, policy: new DefaultPolicy() });

  const startedAt = Date.now();
  await executor.runAll([call('c1', 'slow'), call('c2', 'slow')], makeContext());
  const elapsed = Date.now() - startedAt;

  // 串行需要约 160ms；并发应接近 80ms。阈值取 130ms 以容忍 CI 抖动。
  assert.ok(elapsed < 130, `期望并发执行，实际耗时 ${elapsed}ms`);
});

test('exclusive 工具串行执行，顺序与模型给出的一致', async () => {
  const order: string[] = [];
  const registry = new ToolRegistry();
  registry.register(
    makeTool('serial', {
      concurrency: 'exclusive',
      async execute(input) {
        const key = (input as { key: string }).key;
        order.push(`start:${key}`);
        await sleep(30);
        order.push(`end:${key}`);
        return { content: key };
      },
    }),
  );

  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({ registry, approver, policy: new DefaultPolicy() });

  await executor.runAll([call('c1', 'serial', { key: 'a' }), call('c2', 'serial', { key: 'b' })], makeContext());

  assert.deepEqual(order, ['start:a', 'end:a', 'start:b', 'end:b']);
});

test('工具忽略 signal 时，超时仍能夺回控制权', async () => {
  const registry = new ToolRegistry();
  registry.register(
    makeTool('stubborn', {
      async execute() {
        // 故意不响应 signal，模拟有缺陷的工具实现。
        await sleep(400);
        return { content: 'too late' };
      },
    }),
  );

  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({
    registry,
    approver,
    policy: new DefaultPolicy(),
    defaultTimeoutMs: 40,
  });

  const startedAt = Date.now();
  const [result] = await executor.runAll([call('c1', 'stubborn')], makeContext());
  const elapsed = Date.now() - startedAt;

  assert.equal(result?.result.isError, true);
  assert.match(result?.result.content ?? '', /超时/);
  assert.ok(elapsed < 300, `超时后应立即返回，实际耗时 ${elapsed}ms`);
});

test('外部中断时返回中断结果', async () => {
  const registry = new ToolRegistry();
  registry.register(
    makeTool('long', {
      async execute() {
        await sleep(1000);
        return { content: 'never' };
      },
    }),
  );

  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({ registry, approver, policy: new DefaultPolicy() });

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 40);

  const [result] = await executor.runAll([call('c1', 'long')], makeContext({ signal: controller.signal }));

  assert.equal(result?.result.isError, true);
  assert.match(result?.result.content ?? '', /中断/);
});

test('onToolBefore 可拒绝执行且不触发审批', async () => {
  let executed = false;
  const registry = new ToolRegistry();
  registry.register(
    makeTool('writer', {
      risk: 'ask',
      async execute() {
        executed = true;
        return { content: 'wrote' };
      },
    }),
  );

  const { approver, requests } = recordingApprover(true);
  const executor = new DefaultToolExecutor({
    registry,
    approver,
    policy: new DefaultPolicy(),
    hooks: { onToolBefore: () => ({ action: 'deny', reason: '示例策略禁止写操作' }) },
  });

  const [result] = await executor.runAll([call('c1', 'writer')], makeContext());

  assert.equal(executed, false);
  assert.equal(result?.result.isError, true);
  assert.match(result?.result.content ?? '', /示例策略禁止写操作/);
  // 钩子先于 policy，因此不应弹出审批
  assert.equal(requests.length, 0);
});

test('onToolBefore 可修改参数，且修改后仍需通过 schema 校验', async () => {
  let received: unknown;
  const registry = new ToolRegistry();
  registry.register(
    makeTool('writer', {
      spec: {
        name: 'writer',
        description: '',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
          additionalProperties: false,
        },
      },
      async execute(input) {
        received = input;
        return { content: 'ok' };
      },
    }),
  );

  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({
    registry,
    approver,
    policy: new DefaultPolicy(),
    hooks: { onToolBefore: () => ({ action: 'modify', input: { text: '已脱敏' } }) },
  });

  await executor.runAll([call('c1', 'writer', { text: 'secret' })], makeContext());

  assert.deepEqual(received, { text: '已脱敏' });
});

test('onToolBefore 修改出非法参数时拒绝执行', async () => {
  let executed = false;
  const registry = new ToolRegistry();
  registry.register(
    makeTool('writer', {
      spec: {
        name: 'writer',
        description: '',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      },
      async execute() {
        executed = true;
        return { content: 'ok' };
      },
    }),
  );

  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({
    registry,
    approver,
    policy: new DefaultPolicy(),
    hooks: { onToolBefore: () => ({ action: 'modify', input: {} }) },
  });

  const [result] = await executor.runAll([call('c1', 'writer', { text: 'x' })], makeContext());

  assert.equal(executed, false);
  assert.equal(result?.result.isError, true);
  assert.match(result?.result.content ?? '', /钩子修改后的参数不合法/);
});

test('onToolAfter 可改写工具结果', async () => {
  const registry = new ToolRegistry();
  registry.register(makeTool('reader'));

  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({
    registry,
    approver,
    policy: new DefaultPolicy(),
    hooks: {
      onToolAfter: (_call, result) => ({ ...result, content: `${result.content}（已脱敏）` }),
    },
  });

  const [result] = await executor.runAll([call('c1', 'reader')], makeContext());

  assert.match(result?.result.content ?? '', /已脱敏/);
});

test('钩子抛错时降级为无钩子，工具照常执行', async () => {
  const registry = new ToolRegistry();
  registry.register(makeTool('reader'));

  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({
    registry,
    approver,
    policy: new DefaultPolicy(),
    hooks: {
      onToolBefore: () => {
        throw new Error('扩展缺陷');
      },
      onToolAfter: () => {
        throw new Error('扩展缺陷');
      },
    },
  });

  const [result] = await executor.runAll([call('c1', 'reader')], makeContext());

  assert.equal(result?.result.isError, undefined);
  assert.equal(result?.result.content, 'ran:reader');
});

test('结果超长时截断并保留提示', async () => {
  const registry = new ToolRegistry();
  registry.register(
    makeTool('verbose', {
      async execute() {
        return { content: 'x'.repeat(500) };
      },
    }),
  );

  const { approver } = recordingApprover(true);
  const executor = new DefaultToolExecutor({
    registry,
    approver,
    policy: new DefaultPolicy(),
    maxResultChars: 100,
  });

  const [result] = await executor.runAll([call('c1', 'verbose')], makeContext());
  const content = result?.result.content ?? '';

  assert.ok(content.length < 200);
  assert.match(content, /截断/);
});
