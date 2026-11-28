/** 主循环：一次 turn 的编排。循环里不出现权限、压缩、存储、提示词策略。 */

import { dispatchCalls, type ApprovalHandler } from './dispatch.js';
import type { EmitEvent } from './events.js';
import type { HookBus } from './hooks.js';
import type { ContentBlock, Message, TurnEndReason, Usage, UserInput } from './messages.js';
import type { PluginOperations } from './operations.js';
import type { ChatRequest, Provider, ProviderEvent } from './provider.js';
import type { Registry } from './registry.js';
import type { Session } from './session.js';
import {
  HarnessError,
  errorMessage,
  isAbortError,
  mergeUsage,
  type Limits,
  type Logger,
} from './utils.js';

export interface TurnDeps {
  registry: Registry;
  hooks: HookBus;
  emit: EmitEvent;
  limits: Limits;
  log: Logger;
  model: string;
  defaultProviderId?: string;
  approve: ApprovalHandler;
  operations: PluginOperations;
}

export interface TurnOutcome {
  reason: TurnEndReason;
  usage?: Usage;
  error?: string;
}

export async function runTurn(
  session: Session,
  turnId: string,
  input: UserInput,
  signal: AbortSignal,
  deps: TurnDeps,
): Promise<TurnOutcome> {
  const hookCtx = {
    sessionId: session.id,
    turnId,
    signal,
    log: deps.log,
  };

  await deps.hooks.run('turn.start', { session: session.view(), turnId, input }, hookCtx);

  let usage: Usage | undefined;
  let reason: TurnEndReason = 'max_steps';
  let error: string | undefined;
  let activeSignal = signal;

  try {
    for (let step = 0; step < deps.limits.maxSteps; step++) {
      if (signal.aborted) {
        reason = 'aborted';
        break;
      }

      const draft = session.buildContextDraft(deps.registry.listTools());
      await deps.hooks.run('context.build', { draft, model: deps.model }, hookCtx);

      const resolved = deps.registry.resolveProvider(deps.model, deps.defaultProviderId);
      if (!resolved) {
        throw new HarnessError(
          'no_provider',
          `没有可用的 Provider: ${deps.model}（可能未装载或已卸载）`,
        );
      }

      const request: ChatRequest = {
        model: resolved.modelId,
        system: draft.system,
        messages: draft.messages,
        tools: draft.tools,
      };
      const operation = deps.operations.begin(resolved.owner, 'provider');
      const combined = combineSignals(signal, operation.signal);
      let assistant;
      try {
        activeSignal = combined.signal;
        assistant = await collectAssistant(resolved.provider, request, activeSignal, {
          sessionId: session.id,
          turnId,
          emit: deps.emit,
        });
      } finally {
        combined.dispose();
        operation.end();
      }
      usage = mergeUsage(usage, assistant.usage);

      if (activeSignal.aborted) {
        reason = 'aborted';
        break;
      }

      const committed = deps.emit({
        type: 'message.committed',
        sessionId: session.id,
        turnId,
        durable: true,
        message: assistant.message,
      });
      session.apply(committed);

      const calls = assistant.message.blocks
        .filter((block): block is Extract<ContentBlock, { type: 'tool_call' }> => block.type === 'tool_call')
        .map((block) => ({ id: block.id, name: block.name, input: block.input }));

      if (calls.length === 0) {
        reason = 'stop';
        break;
      }

      const outcomes = await dispatchCalls(
        {
          registry: deps.registry,
          hooks: deps.hooks,
          emit: deps.emit,
          limits: deps.limits,
          approve: deps.approve,
          operations: deps.operations,
        },
        calls,
        {
          sessionId: session.id,
          turnId,
          cwd: session.cwd,
          signal,
          whitelist: draft.tools,
          log: deps.log,
        },
      );
      activeSignal = signal;

      for (const outcome of outcomes) {
        const completed = deps.emit({
          type: 'tool.completed',
          sessionId: session.id,
          turnId,
          durable: true,
          callId: outcome.call.id,
          name: outcome.call.name,
          content: outcome.result.content,
          isError: outcome.result.isError === true,
        });
        session.apply(completed);
      }

      if (signal.aborted) {
        reason = 'aborted';
        break;
      }
    }
  } catch (err) {
    if (signal.aborted || activeSignal.aborted || isAbortError(err)) {
      reason = 'aborted';
    } else {
      reason = 'error';
      error = errorMessage(err);
      deps.log.error(`turn 执行失败: ${session.id}/${turnId}`, { error: err });
    }
  }

  const finished = deps.emit({
    type: 'turn.finished',
    sessionId: session.id,
    turnId,
    durable: true,
    reason,
    ...(usage ? { usage } : {}),
    ...(error ? { error } : {}),
  });
  session.apply(finished);

  await deps.hooks.run(
    'turn.end',
    {
      session: session.view(),
      turnId,
      reason,
      ...(usage ? { usage } : {}),
      ...(error ? { error } : {}),
    },
    hookCtx,
  );

  return { reason, ...(usage ? { usage } : {}), ...(error ? { error } : {}) };
}

interface BlockAccumulator {
  kind: 'text' | 'reasoning' | 'tool';
  text: string;
  json: string;
  id: string;
  name: string;
}

export interface AssistantCollection {
  message: Message;
  usage?: Usage;
}

export async function collectAssistant(
  provider: Provider,
  request: ChatRequest,
  signal: AbortSignal,
  deps: { sessionId: string; turnId: string; emit: EmitEvent },
): Promise<AssistantCollection> {
  const accumulators = new Map<number, BlockAccumulator>();
  const order: number[] = [];
  let usage: Usage | undefined;

  const ensure = (index: number, kind: BlockAccumulator['kind']): BlockAccumulator => {
    let acc = accumulators.get(index);
    if (!acc) {
      acc = { kind, text: '', json: '', id: '', name: '' };
      accumulators.set(index, acc);
      order.push(index);
    }
    acc.kind = kind;
    return acc;
  };

  for await (const event of provider.stream(request, signal) as AsyncIterable<ProviderEvent>) {
    switch (event.type) {
      case 'text': {
        const acc = ensure(event.index, 'text');
        acc.text += event.delta;
        deps.emit({
          type: 'text.delta',
          sessionId: deps.sessionId,
          turnId: deps.turnId,
          durable: false,
          index: event.index,
          delta: event.delta,
        });
        break;
      }
      case 'reasoning': {
        const acc = ensure(event.index, 'reasoning');
        acc.text += event.delta;
        deps.emit({
          type: 'reasoning.delta',
          sessionId: deps.sessionId,
          turnId: deps.turnId,
          durable: false,
          index: event.index,
          delta: event.delta,
        });
        break;
      }
      case 'tool_call_start': {
        const acc = ensure(event.index, 'tool');
        acc.id = event.id;
        acc.name = event.name;
        deps.emit({
          type: 'tool_call.start',
          sessionId: deps.sessionId,
          turnId: deps.turnId,
          durable: false,
          index: event.index,
          id: event.id,
          name: event.name,
        });
        break;
      }
      case 'tool_call_delta': {
        const acc = ensure(event.index, 'tool');
        if (event.id) acc.id = event.id;
        acc.json += event.json;
        deps.emit({
          type: 'tool_call.delta',
          sessionId: deps.sessionId,
          turnId: deps.turnId,
          durable: false,
          index: event.index,
          id: acc.id,
          json: event.json,
        });
        break;
      }
      case 'usage': {
        usage = event.usage;
        break;
      }
      case 'finish':
        break;
      default:
        break;
    }
  }

  if (signal.aborted) throw new HarnessError('aborted', 'Provider 流已取消');

  const blocks: ContentBlock[] = [];
  for (const index of order) {
    const acc = accumulators.get(index);
    if (!acc) continue;
    switch (acc.kind) {
      case 'text':
        blocks.push({ type: 'text', text: acc.text });
        break;
      case 'reasoning':
        blocks.push({ type: 'reasoning', text: acc.text });
        break;
      case 'tool':
        blocks.push({
          type: 'tool_call',
          id: acc.id || `call-${index}`,
          name: acc.name,
          input: parseToolInput(acc.json),
        });
        break;
    }
  }

  return {
    message: { role: 'assistant', blocks },
    ...(usage ? { usage } : {}),
  };
}

interface CombinedSignal {
  signal: AbortSignal;
  dispose(): void;
}

/** 合并 turn 信号与插件操作信号；调用方负责 dispose 监听器。 */
function combineSignals(turn: AbortSignal, plugin: AbortSignal): CombinedSignal {
  if (turn.aborted || plugin.aborted) {
    return { signal: turn.aborted ? turn : plugin, dispose: () => undefined };
  }
  const controller = new AbortController();
  const onAbort = (): void => controller.abort(turn.aborted ? turn.reason : plugin.reason);
  turn.addEventListener('abort', onAbort, { once: true });
  plugin.addEventListener('abort', onAbort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      turn.removeEventListener('abort', onAbort);
      plugin.removeEventListener('abort', onAbort);
    },
  };
}

function parseToolInput(json: string): unknown {
  const trimmed = json.trim();
  if (trimmed === '') return {};
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return json;
  }
}
