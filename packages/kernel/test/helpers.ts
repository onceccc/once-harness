/** 内核测试替身：脚本化 Provider、内存工具、测试宿主。不碰文件系统与网络。 */

import {
  createHarness,
  type ApprovalHandler,
  type ApprovalRequest,
  type ChatRequest,
  type Harness,
  type HarnessEvent,
  type Limits,
  type Plugin,
  type PluginContext,
  type Provider,
  type ProviderEvent,
  type Tool,
  type ToolContext,
  type ToolPreview,
  type ToolResult,
  type Usage,
} from '@once/kernel';

export interface TestKernel {
  harness: Harness;
  events: HarnessEvent[];
  approvals: ApprovalRequest[];
}

export interface TestKernelOptions {
  limits?: Partial<Limits>;
  approve?: ApprovalHandler;
  defaultProviderId?: string;
}

export function createTestKernel(options: TestKernelOptions = {}): TestKernel {
  const events: HarnessEvent[] = [];
  const approvals: ApprovalRequest[] = [];
  let ids = 0;
  let time = 1_700_000_000_000;
  const baseApprove: ApprovalHandler =
    options.approve ??
    (async () => ({
      allowed: true,
      scope: 'once' as const,
    }));
  const harness = createHarness({
    harnessVersion: 'test',
    newId: (prefix) => `${prefix}-${++ids}`,
    now: () => ++time,
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.defaultProviderId ? { defaultProviderId: options.defaultProviderId } : {}),
    approve: async (request, signal) => {
      approvals.push(request);
      return baseApprove(request, signal);
    },
  });
  harness.subscribe((event) => events.push(event));
  return { harness, events, approvals };
}

export interface ScriptToolCall {
  id?: string;
  name: string;
  input?: unknown;
  rawJson?: string;
}

export interface ScriptStep {
  text?: string;
  reasoning?: string;
  toolCalls?: ScriptToolCall[];
  usage?: Usage;
  error?: string;
  hang?: boolean;
  finish?: 'stop' | 'tool_calls' | 'length';
}

export interface ScriptedProvider {
  provider: Provider;
  calls: ChatRequest[];
  push(step: ScriptStep): void;
  remaining(): number;
}

export function createScriptedProvider(steps: ScriptStep[] = []): ScriptedProvider {
  const queue = [...steps];
  const calls: ChatRequest[] = [];
  let callIds = 0;
  const provider: Provider = {
    id: 'scripted',
    listModels: () => [
      { id: 'model', contextWindow: 128_000, maxOutputTokens: 4096, supportsTools: true },
    ],
    async *stream(req, signal): AsyncIterable<ProviderEvent> {
      calls.push(req);
      const step = queue.shift();
      if (!step) throw new Error('脚本化 Provider 没有剩余步骤');
      if (step.hang) {
        await waitForAbort(signal);
        return;
      }
      if (step.error) throw new Error(step.error);

      let index = 0;
      if (step.reasoning !== undefined) {
        yield { type: 'reasoning', index, delta: step.reasoning };
        index++;
      }
      if (step.text !== undefined) {
        const textIndex = index;
        const middle = Math.max(1, Math.floor(step.text.length / 2));
        yield { type: 'text', index: textIndex, delta: step.text.slice(0, middle) };
        if (step.text.length > middle) {
          yield { type: 'text', index: textIndex, delta: step.text.slice(middle) };
        }
        index++;
      }
      for (const call of step.toolCalls ?? []) {
        const id = call.id ?? `call-${++callIds}`;
        const json = call.rawJson ?? JSON.stringify(call.input ?? {});
        yield { type: 'tool_call_start', index, id, name: call.name };
        const middle = Math.max(1, Math.floor(json.length / 2));
        yield { type: 'tool_call_delta', index, id, json: json.slice(0, middle) };
        if (json.length > middle) {
          yield { type: 'tool_call_delta', index, id, json: json.slice(middle) };
        }
        index++;
      }
      if (step.usage) yield { type: 'usage', usage: step.usage };
      const reason =
        step.finish ?? ((step.toolCalls?.length ?? 0) > 0 ? 'tool_calls' : 'stop');
      yield { type: 'finish', reason };
    },
  };
  return {
    provider,
    calls,
    push: (step) => queue.push(step),
    remaining: () => queue.length,
  };
}

export function providerPlugin(pluginId: string, provider: Provider): Plugin {
  return {
    id: pluginId,
    setup(ctx) {
      ctx.registerProvider(provider);
    },
  };
}

export function toolsPlugin(pluginId: string, tools: readonly Tool[]): Plugin {
  return {
    id: pluginId,
    setup(ctx) {
      for (const tool of tools) ctx.registerTool(tool);
    },
  };
}

export function makePlugin(
  id: string,
  setup: (ctx: PluginContext) => void | Promise<void>,
): Plugin {
  return { id, setup };
}

export interface TestToolOptions {
  name?: string;
  description?: string;
  readOnly?: boolean;
  inputSchema?: Tool['inputSchema'];
  execute?: (input: unknown, ctx: ToolContext) => Promise<ToolResult>;
  preview?: (input: unknown, ctx: ToolContext) => Promise<ToolPreview>;
}

export function testTool(options: TestToolOptions = {}): Tool {
  const annotations: Tool['annotations'] = { readOnly: options.readOnly ?? true, risk: 'low' };
  return {
    name: options.name ?? 'test_tool',
    description: options.description ?? '测试工具',
    inputSchema: options.inputSchema ?? {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false,
    },
    annotations,
    async execute(input, ctx) {
      if (options.execute) return options.execute(input, ctx);
      const value =
        typeof input === 'object' && input !== null && 'value' in input
          ? String((input as { value: unknown }).value)
          : '';
      return { content: `ok:${value}` };
    },
    ...(options.preview ? { preview: options.preview } : {}),
  };
}

export async function loadPlugin(
  harness: Harness,
  plugin: Plugin,
  config: Record<string, unknown> = {},
): Promise<void> {
  const ctx = harness.createPluginContext({
    id: plugin.id,
    dataDir: `/tmp/once-test/${plugin.id}`,
    config,
  });
  await plugin.setup(ctx);
  harness.commitPlugin(plugin.id);
}

export function eventsOfType<T extends HarnessEvent['type']>(
  events: readonly HarnessEvent[],
  type: T,
): Array<Extract<HarnessEvent, { type: T }>> {
  return events.filter((event): event is Extract<HarnessEvent, { type: T }> => event.type === type);
}

export function durableEvents(events: readonly HarnessEvent[]): HarnessEvent[] {
  return events.filter((event) => event.durable);
}

export async function waitFor(
  predicate: () => boolean,
  timeoutMs = 1000,
  label = '条件',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待${label}超时`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
}
