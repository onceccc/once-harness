import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ContextManager,
  Session,
  runTurn,
  type ChatRequest,
  type EventSink,
  type ExecutedTool,
  type HarnessEvent,
  type Provider,
  type ShellDescriptor,
  type StreamEvent,
  type ToolCall,
  type ToolExecutor,
} from '../src/index.ts';

/**
 * 内核测试完全在内存中进行：无文件系统、无子进程、无网络。
 * 这是架构不变量 1（内核零 IO）的直接验证——若哪天 core 里混入了 IO，
 * 这批测试会最先失败。
 */

interface ScriptStep {
  text?: string;
  calls?: Array<{ name: string; input: unknown }>;
}

function scriptedProvider(steps: ScriptStep[]): Provider {
  let cursor = 0;
  return {
    id: 'scripted',
    async *stream(_request: ChatRequest): AsyncIterable<StreamEvent> {
      const step = steps[cursor] ?? {};
      cursor += 1;

      if (step.text) {
        yield { type: 'text_delta', text: step.text };
      }

      const calls = step.calls ?? [];
      for (let index = 0; index < calls.length; index += 1) {
        const call = calls[index];
        if (!call) continue;
        const id = `call_${index}`;
        yield { type: 'tool_use_start', id, name: call.name };
        yield { type: 'tool_use_delta', id, json: JSON.stringify(call.input) };
      }

      yield { type: 'usage', inputTokens: 10, outputTokens: 5 };
      yield { type: 'done', stopReason: calls.length > 0 ? 'tool_use' : 'end_turn' };
    },
  };
}

interface RecordingExecutor extends ToolExecutor {
  readonly invoked: ToolCall[];
}

function recordingExecutor(): RecordingExecutor {
  const invoked: ToolCall[] = [];

  return {
    invoked,
    async runAll(calls: ToolCall[]): Promise<ExecutedTool[]> {
      invoked.push(...calls);
      return calls.map((call) => ({
        call,
        result: { content: `ok:${call.name}` },
        durationMs: 1,
      }));
    },
  };
}

const shell: ShellDescriptor = {
  platform: 'darwin',
  kind: 'zsh',
  executable: '/bin/zsh',
  buildArgs: (script) => ['-lc', script],
};

function harness(options: {
  steps: ScriptStep[];
  executor?: ToolExecutor;
  maxSteps?: number;
  signal?: AbortSignal;
}): { session: Session; events: HarnessEvent[]; emit: EventSink; deps: Parameters<typeof runTurn>[2] } {
  const session = new Session({ limits: { maxSteps: options.maxSteps ?? 8 } });
  const events: HarnessEvent[] = [];
  const emit: EventSink = (event) => {
    events.push(event);
  };

  const context = new ContextManager({
    model: 'test-model',
    system: 'test system',
    tools: [],
  });

  return {
    session,
    events,
    emit,
    deps: {
      provider: scriptedProvider(options.steps),
      context,
      executor: options.executor ?? recordingExecutor(),
      emit,
      cwd: '/tmp',
      shell,
      ...(options.signal ? { signal: options.signal } : {}),
    },
  };
}

test('完成一次工具调用后正常结束，消息序列符合预期', async () => {
  const executor = recordingExecutor();
  const { session, events, deps } = harness({
    steps: [{ calls: [{ name: 'read_file', input: { path: 'a.txt' } }] }, { text: '完成' }],
    executor,
  });

  const outcome = await runTurn(session, '读取 a.txt', deps);

  assert.equal(outcome.stopReason, 'end_turn');
  assert.equal(outcome.steps, 2);
  assert.equal(executor.invoked.length, 1);

  // user + assistant(tool_use) + tool(result) + assistant(text)
  assert.equal(session.messages.length, 4);
  assert.deepEqual(
    session.messages.map((message) => message.role),
    ['user', 'assistant', 'tool', 'assistant'],
  );

  const types = events.map((event) => event.type);
  assert.ok(types.includes('turn.started'));
  assert.ok(types.includes('tool.requested'));
  assert.ok(types.includes('tool.completed'));
  assert.equal(types.at(-1), 'turn.finished');
});

test('工具参数不是合法 JSON 时不进入执行器，而是回灌错误结果', async () => {
  const executor = recordingExecutor();
  const provider: Provider = {
    id: 'broken-json',
    async *stream(): AsyncIterable<StreamEvent> {
      yield { type: 'tool_use_start', id: 'bad', name: 'read_file' };
      yield { type: 'tool_use_delta', id: 'bad', json: '{"path":' };
      yield { type: 'done', stopReason: 'tool_use' };
    },
  };

  const session = new Session({ limits: { maxSteps: 4 } });
  const events: HarnessEvent[] = [];
  const context = new ContextManager({ model: 'm', system: 's', tools: [] });

  const outcome = await runTurn(session, '触发坏参数', {
    provider,
    context,
    executor,
    emit: (event) => events.push(event),
    cwd: '/tmp',
    shell,
  });

  // 执行器不应收到调用
  assert.equal(executor.invoked.length, 0);

  const toolMessage = session.messages.find((message) => message.role === 'tool');
  assert.ok(toolMessage);
  const block = toolMessage.blocks[0];
  assert.ok(block && block.type === 'tool_result');
  assert.equal(block.isError, true);

  // 模型未再给出工具调用，循环在步数上限处退出
  assert.equal(outcome.stopReason, 'max_steps');
});

test('达到步数上限时停止，不会无限循环', async () => {
  const alwaysTool: ScriptStep[] = Array.from({ length: 10 }, () => ({
    calls: [{ name: 'bash', input: { command: 'echo hi' } }],
  }));

  const { session, deps } = harness({ steps: alwaysTool, maxSteps: 3 });
  const outcome = await runTurn(session, '死循环测试', deps);

  assert.equal(outcome.stopReason, 'max_steps');
  assert.equal(outcome.steps, 3);
});

test('已中断的信号不会发起模型调用', async () => {
  const controller = new AbortController();
  controller.abort();

  const executor = recordingExecutor();
  const { session, deps } = harness({ steps: [{ text: '不应出现' }], executor, signal: controller.signal });

  const outcome = await runTurn(session, '中断测试', deps);

  assert.equal(outcome.stopReason, 'aborted');
  assert.equal(executor.invoked.length, 0);
  // 仅追加了用户消息，未产生 assistant 消息
  assert.equal(session.messages.length, 1);
});

test('编辑器上下文注入系统提示词，且不污染消息历史', async () => {
  let capturedSystem = '';

  const provider: Provider = {
    id: 'capture',
    async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
      capturedSystem = request.system;
      yield { type: 'done', stopReason: 'end_turn' };
    },
  };

  const session = new Session({ limits: { maxSteps: 2 } });
  const context = new ContextManager({ model: 'm', system: '基础提示', tools: [] });

  await runTurn(session, '修复错误', {
    provider,
    context,
    executor: recordingExecutor(),
    emit: () => undefined,
    cwd: '/tmp',
    shell,
    editor: {
      activeFile: 'src/a.ts',
      selection: { startLine: 1, endLine: 3 },
      diagnostics: ['错误 第 2 行: 类型不匹配'],
    },
  });

  assert.match(capturedSystem, /当前编辑器上下文/);
  assert.match(capturedSystem, /src\/a\.ts/);
  assert.match(capturedSystem, /类型不匹配/);
  assert.match(capturedSystem, /第 1 行至第 3 行/);

  // 诊断属于「此刻的编辑器状态」，不应进入消息历史，否则回放与压缩都会受污染
  assert.ok(!JSON.stringify(session.messages).includes('类型不匹配'));
});

test('钩子可改写用户提示词，并在轮次结束时收到汇总', async () => {
  const summaries: Array<{ stopReason: string; steps: number }> = [];

  const { session, deps } = harness({ steps: [{ text: '好' }] });

  await runTurn(session, '原始输入', {
    ...deps,
    hooks: {
      onUserPromptSubmit: (prompt) => `【项目规范】${prompt}`,
      onTurnEnd: (summary) => {
        summaries.push({ stopReason: summary.stopReason, steps: summary.steps });
      },
    },
  });

  const firstBlock = session.messages[0]?.blocks[0];
  assert.ok(firstBlock && firstBlock.type === 'text');
  assert.match(firstBlock.text, /【项目规范】原始输入/);

  assert.equal(summaries.length, 1);
  assert.equal(summaries[0]?.stopReason, 'end_turn');
});

test('钩子抛错时降级为原始行为，不影响整轮', async () => {
  const { session, deps } = harness({ steps: [{ text: '完成' }] });

  const outcome = await runTurn(session, '正常输入', {
    ...deps,
    hooks: {
      onUserPromptSubmit: () => {
        throw new Error('扩展代码有缺陷');
      },
      onTurnEnd: () => {
        throw new Error('扩展代码有缺陷');
      },
    },
  });

  assert.equal(outcome.stopReason, 'end_turn');
  const firstBlock = session.messages[0]?.blocks[0];
  assert.ok(firstBlock && firstBlock.type === 'text');
  assert.equal(firstBlock.text, '正常输入');
});

test('上下文超出预算时触发压缩事件', async () => {
  const longText = 'x'.repeat(3000);
  const { session, events, deps } = harness({
    steps: [{ text: 'ok' }],
    maxSteps: 2,
  });

  // 预设一个很紧的预算，促使 fit() 丢弃消息
  session.limits.maxContextTokens = 1200;
  session.append({ id: 'm1', role: 'user', blocks: [{ type: 'text', text: longText }], createdAt: 0 });
  session.append({ id: 'm2', role: 'assistant', blocks: [{ type: 'text', text: longText }], createdAt: 1 });

  await runTurn(session, '压缩测试', deps);

  assert.ok(events.some((event) => event.type === 'context.compacted'));
});
