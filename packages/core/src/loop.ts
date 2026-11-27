import type { ContextManager, EditorContext } from './context';
import type { EventSink, StopReason } from './events';
import type { HookContext, Hooks, TurnSummary } from './hooks';
import { assistantMessage, toolResultMessage, userMessage } from './messages';
import type { Provider, StreamEvent } from './provider';
import type { Session } from './session';
import type { ShellDescriptor, ToolContext } from './tool';
import type { ContentBlock, ToolCall, ToolResult, Usage } from './types';
import { newId } from './utils';

export interface ExecutedTool {
  call: ToolCall;
  result: ToolResult;
  durationMs: number;
}

/**
 * 工具执行器契约。
 *
 * 内核只依赖这个接口，不依赖具体实现——并发策略、超时、参数校验都在 runtime 层。
 * 这样 core 可以在无文件系统、无子进程的环境下被完整测试。
 */
export interface ToolExecutor {
  runAll(calls: ToolCall[], context: ToolContext): Promise<ExecutedTool[]>;
}

export interface TurnDeps {
  provider: Provider;
  context: ContextManager;
  executor: ToolExecutor;
  emit: EventSink;
  cwd: string;
  shell: ShellDescriptor;
  signal?: AbortSignal;
  /**
   * 编辑器侧上下文（当前文件、选区、诊断）。
   * 由界面层提供，作为独立段落注入系统提示词，不进入消息历史。
   */
  editor?: EditorContext;
  /** 生命周期钩子，全部可选。 */
  hooks?: Hooks;
  /** 每轮工具执行后触发，用于持久化检查点。 */
  onCheckpoint?(session: Session): void | Promise<void>;
}

export interface TurnOutcome {
  turnId: string;
  stopReason: StopReason;
  usage: Usage;
  steps: number;
}

interface CollectedCall {
  call: ToolCall;
  parseError?: string;
}

interface Collected {
  blocks: ContentBlock[];
  calls: CollectedCall[];
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens';
  usage: Usage;
}

/**
 * 执行一轮对话。
 *
 * 刻意保持「只搬运、不含策略」：压缩在 context.build，权限在 executor.runAll，
 * 持久化在 onCheckpoint。任何新策略都应该加在这些接缝上，而不是改这里。
 */
export async function runTurn(session: Session, input: string, deps: TurnDeps): Promise<TurnOutcome> {
  const turnId = newId('turn');
  let usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let stopReason: StopReason = 'end_turn';
  let hitLimit = true;
  let steps = 0;

  const hookContext: HookContext = { agentId: session.agentId, turnId, cwd: deps.cwd };

  deps.emit({ type: 'turn.started', agentId: session.agentId, turnId });
  session.append(userMessage(await applyPromptHook(deps.hooks, input, hookContext)));

  try {
    while (steps < session.limits.maxSteps) {
      steps += 1;
      if (deps.signal?.aborted === true) {
        stopReason = 'aborted';
        hitLimit = false;
        break;
      }

      const built = await deps.context.build(session, deps.editor, deps.signal);
      if (built.compaction) {
        deps.emit({ type: 'context.compacted', turnId, ...built.compaction });
      }

      const collected = await collect(
        deps.provider.stream({
          ...built.request,
          ...(deps.signal ? { signal: deps.signal } : {}),
        }),
        turnId,
        deps.emit,
      );

      usage = addUsage(usage, collected.usage);
      session.append(assistantMessage(collected.blocks));

      if (collected.stopReason !== 'tool_use' || collected.calls.length === 0) {
        stopReason = collected.stopReason === 'max_tokens' ? 'max_tokens' : 'end_turn';
        hitLimit = false;
        break;
      }

      const context: ToolContext = {
        agentId: session.agentId,
        turnId,
        cwd: deps.cwd,
        shell: deps.shell,
        signal: deps.signal ?? new AbortController().signal,
        emit: deps.emit,
      };

      for (const item of collected.calls) {
        deps.emit({ type: 'tool.requested', turnId, call: item.call });
      }

      const executed = await executeCalls(collected.calls, deps.executor, context);

      for (const item of executed) {
        deps.emit({
          type: 'tool.completed',
          turnId,
          callId: item.call.id,
          toolName: item.call.name,
          result: item.result,
          durationMs: item.durationMs,
        });
      }

      session.append(
        toolResultMessage(executed.map((item) => ({ call: item.call, result: item.result }))),
      );
      await deps.onCheckpoint?.(session);
    }

    if (hitLimit) stopReason = 'max_steps';
  } catch (error) {
    deps.emit({
      type: 'turn.failed',
      turnId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  deps.emit({ type: 'turn.finished', turnId, usage, stopReason });

  // 每轮结束都落检查点。
  // 早期实现只在「工具执行后」保存，导致纯对话轮次没有检查点、无法 resume —— 这是真实缺陷。
  await deps.onCheckpoint?.(session);
  await applyTurnEndHook(deps.hooks, { turnId, stopReason, steps, usage }, hookContext);
  return { turnId, stopReason, usage, steps };
}

/**
 * 钩子统一走「安全包装」：
 * 扩展方代码由第三方提供，其异常不应摧毁用户的整轮任务，
 * 因此任何钩子失败都降级为「无钩子」行为，而不是向上抛。
 */
async function applyPromptHook(hooks: Hooks | undefined, prompt: string, context: HookContext): Promise<string> {
  if (!hooks?.onUserPromptSubmit) return prompt;
  try {
    const next = await hooks.onUserPromptSubmit(prompt, context);
    return typeof next === 'string' && next.length > 0 ? next : prompt;
  } catch {
    return prompt;
  }
}

async function applyTurnEndHook(hooks: Hooks | undefined, summary: TurnSummary, context: HookContext): Promise<void> {
  if (!hooks?.onTurnEnd) return;
  try {
    await hooks.onTurnEnd(summary, context);
  } catch {
    // 忽略：统计/通知类钩子失败不应影响任务结果。
  }
}

/**
 * 参数解析失败的调用不进入执行器，直接产出结构化错误回灌模型，
 * 使模型能在下一轮自我纠正，而不是让整轮崩溃。
 */
async function executeCalls(
  calls: CollectedCall[],
  executor: ToolExecutor,
  context: ToolContext,
): Promise<ExecutedTool[]> {
  const runnable: ToolCall[] = [];
  for (const item of calls) {
    if (!item.parseError) runnable.push(item.call);
  }

  const executed = runnable.length > 0 ? await executor.runAll(runnable, context) : [];

  const byId = new Map<string, ExecutedTool>();
  for (const item of executed) byId.set(item.call.id, item);
  for (const item of calls) {
    if (!item.parseError) continue;
    byId.set(item.call.id, {
      call: item.call,
      result: { content: `工具参数不是合法 JSON：${item.parseError}`, isError: true },
      durationMs: 0,
    });
  }

  const ordered: ExecutedTool[] = [];
  for (const item of calls) {
    const found = byId.get(item.call.id);
    if (found) ordered.push(found);
  }
  return ordered;
}

/** 收流：边转发事件边累积内容块，工具参数按增量 JSON 拼接。 */
async function collect(
  stream: AsyncIterable<StreamEvent>,
  turnId: string,
  emit: EventSink,
): Promise<Collected> {
  const textParts: string[] = [];
  const reasoningParts: string[] = [];
  const pending = new Map<string, { name: string; json: string }>();
  let usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let stopReason: Collected['stopReason'] = 'end_turn';

  for await (const event of stream) {
    switch (event.type) {
      case 'text_delta':
        textParts.push(event.text);
        emit({ type: 'assistant.delta', turnId, text: event.text });
        break;
      case 'reasoning_delta':
        reasoningParts.push(event.text);
        emit({ type: 'assistant.reasoning', turnId, text: event.text });
        break;
      case 'tool_use_start':
        pending.set(event.id, { name: event.name, json: '' });
        break;
      case 'tool_use_delta': {
        const entry = pending.get(event.id);
        if (entry) entry.json += event.json;
        break;
      }
      case 'usage':
        usage = { inputTokens: event.inputTokens, outputTokens: event.outputTokens };
        break;
      case 'done':
        stopReason = event.stopReason;
        break;
    }
  }

  const blocks: ContentBlock[] = [];
  const text = textParts.join('');
  if (text.length > 0) blocks.push({ type: 'text', text });
  const reasoning = reasoningParts.join('');
  if (reasoning.length > 0) blocks.push({ type: 'reasoning', text: reasoning });

  const calls: CollectedCall[] = [];
  for (const [id, entry] of pending) {
    const parsed = parseToolInput(entry.json);
    const input = parsed.ok ? parsed.value : {};
    blocks.push({ type: 'tool_use', id, name: entry.name, input });
    const call: ToolCall = { id, name: entry.name, input };
    calls.push(parsed.ok ? { call } : { call, parseError: parsed.error });
  }

  return { blocks, calls, stopReason, usage };
}

function parseToolInput(json: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = json.trim();
  if (trimmed.length === 0) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function addUsage(left: Usage, right: Usage): Usage {
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
  };
}
