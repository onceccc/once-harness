import test from 'node:test';
import assert from 'node:assert/strict';
import {
  silentLogger,
  type ApprovalHandler,
  type ApprovalRequest,
  type Plugin,
  type Tool,
} from '@once/kernel';
import { createHost } from '@once/host';
import { createMemoryDistribution } from '@once/host/demo';

const baseConfig = {
  model: 'mock/scripted',
  cwd: '/work',
  dataDir: '/tmp/once-host-test',
};

function toolPlugin(id: string, tools: readonly Tool[]): Plugin {
  return {
    id,
    setup(ctx) {
      for (const tool of tools) ctx.registerTool(tool);
    },
  };
}

const echo: Tool = {
  name: 'echo',
  description: '回显',
  inputSchema: {
    type: 'object',
    properties: { value: { type: 'string' } },
    required: ['value'],
  },
  annotations: { readOnly: true },
  async execute(input) {
    return { content: `echo:${String((input as { value: string }).value)}` };
  },
};

test('演示发行版完成闭环，close 后插件与工具全部撤销', async () => {
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: createMemoryDistribution({ policyMode: 'allow' }),
    logger: silentLogger,
  });

  assert.equal(host.activePluginIds().length, 4);
  assert.ok(host.pluginStates().every((state) => state.state === 'active'));

  const session = await host.createSession();
  const result = await session.run('hello');
  assert.equal(result.reason, 'stop');
  const messages = session.view().messages;
  assert.equal(messages.length, 4);
  assert.equal(messages[2]?.role, 'tool');

  await host.close();
  assert.ok(host.pluginStates().every((state) => state.state === 'unloaded'));
  assert.deepEqual(host.harness.registry.listTools(), []);
});

test('单个插件 setup 抛错不影响宿主与其他插件', async () => {
  const broken: Plugin = {
    id: 'broken',
    setup() {
      throw new Error('setup boom');
    },
  };
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [broken, toolPlugin('healthy', [echo])],
    logger: silentLogger,
  });

  const states = host.pluginStates();
  const brokenState = states.find((state) => state.id === 'broken');
  assert.equal(brokenState?.state, 'failed');
  assert.match(brokenState?.lastError ?? '', /setup boom/);
  assert.equal(states.find((state) => state.id === 'healthy')?.state, 'active');
  assert.equal(host.harness.registry.resolveTool('echo')?.name, 'echo');
});

test('setup 超时被标记 failed，宿主仍可启动', async () => {
  const hanging: Plugin = {
    id: 'hanging',
    setup: () => new Promise<void>(() => undefined),
  };
  const host = await createHost({
    config: { ...baseConfig, limits: { setupTimeoutMs: 20 } },
    configFiles: false,
    plugins: [hanging],
    logger: silentLogger,
  });

  const state = host.pluginStates()[0];
  assert.equal(state?.state, 'failed');
  assert.match(state?.lastError ?? '', /超时/);
  assert.equal(host.activePluginIds().length, 0);
});

test('工具名冲突使后装载插件失败，先装载插件保持可用', async () => {
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [toolPlugin('first', [echo]), toolPlugin('second', [echo])],
    logger: silentLogger,
  });

  assert.equal(host.pluginStates().find((state) => state.id === 'first')?.state, 'active');
  const second = host.pluginStates().find((state) => state.id === 'second');
  assert.equal(second?.state, 'failed');
  assert.match(second?.lastError ?? '', /冲突/);
  assert.equal(host.harness.registry.listTools().length, 1);
});

test('审批拒绝时 demo_write 不执行，审批请求携带 diff 预览', async () => {
  const approvals: ApprovalRequest[] = [];
  const approve: ApprovalHandler = async (request) => {
    approvals.push(request);
    return { allowed: false, reason: '用户拒绝' };
  };
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: createMemoryDistribution({ policyMode: 'ask' }),
    approve,
    logger: silentLogger,
  });
  const session = await host.createSession();
  await session.run('write: hello');

  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.preview?.title, '修改 demo.txt');
  assert.match(approvals[0]?.preview?.diff ?? '', /\+hello/);
  const toolBlock = session.view().messages[2]?.blocks[0];
  assert.equal(toolBlock?.type, 'tool_result');
  if (toolBlock?.type === 'tool_result') {
    assert.equal(toolBlock.isError, true);
    assert.match(toolBlock.content, /permission_denied/);
  }
});

test('会话级授权跨 turn 生效，后续写入不再询问', async () => {
  const approvals: ApprovalRequest[] = [];
  const approve: ApprovalHandler = async (request) => {
    approvals.push(request);
    return { allowed: true, scope: 'session' };
  };
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: createMemoryDistribution({ policyMode: 'ask' }),
    approve,
    logger: silentLogger,
  });
  const session = await host.createSession();

  await session.run('write: first');
  assert.equal(approvals.length, 1);
  await session.run('write: second');
  assert.equal(approvals.length, 1);
  const messages = session.view().messages;
  const lastTool = messages.filter((message) => message.role === 'tool').at(-1);
  const block = lastTool?.blocks[0];
  if (block?.type === 'tool_result') {
    assert.equal(block.isError, false);
    assert.match(block.content, /second/);
  } else {
    assert.fail('缺少工具结果');
  }
});

test('close 先调用插件 dispose，再执行 onDispose 清理', async () => {
  const order: string[] = [];
  const plugin: Plugin = {
    id: 'lifecycle',
    setup(ctx) {
      ctx.onDispose(() => {
        order.push('onDispose');
      });
    },
    dispose() {
      order.push('dispose');
    },
  };
  const host = await createHost({
    config: baseConfig,
    configFiles: false,
    plugins: [plugin],
    logger: silentLogger,
  });
  await host.close();
  assert.deepEqual(order, ['dispose', 'onDispose']);
});
