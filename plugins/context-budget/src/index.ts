/** 上下文预算：把较早消息替换为摘要（只改视图，不改事件日志）。 */

import {
  definePlugin,
  type ChatRequest,
  type ContextDraft,
  type ContentBlock,
  type Message,
  type Plugin,
  type ResolvedProvider,
} from '@once/plugin-sdk';

export type SummaryEngine = 'extractive' | 'model';

export interface ContextBudgetConfig {
  enabled: boolean;
  maxInputTokens: number;
  keepRecentMessages: number;
  keepFirstUser: boolean;
  summaryMaxChars: number;
  charsPerToken: number;
  /** 默认 extractive；model 通过当前 Provider 生成摘要（失败回退 extractive）。 */
  summarizer: SummaryEngine;
  modelMaxInputChars: number;
  modelTimeoutMs: number;
  maxModelCallsPerSession: number;
}

export const DEFAULT_CONTEXT_BUDGET: ContextBudgetConfig = {
  enabled: true,
  maxInputTokens: 100_000,
  keepRecentMessages: 8,
  keepFirstUser: true,
  summaryMaxChars: 2000,
  charsPerToken: 4,
  summarizer: 'extractive',
  modelMaxInputChars: 8000,
  modelTimeoutMs: 15_000,
  maxModelCallsPerSession: 10,
};

export const COMPACTED_EVENT = 'plugin:@once/plugin-context-budget:compacted';

export interface CacheEntry {
  key: string;
  summary: string;
  dropped: number;
  estimatedBefore: number;
  estimatedAfter: number;
}

export interface CompressionResult {
  dropped: number;
  estimatedBefore: number;
  estimatedAfter: number;
  cached: boolean;
  engine: SummaryEngine;
  cache: CacheEntry;
}

export interface SummarizeRequest {
  model: string;
  messages: readonly Message[];
  maxChars: number;
  signal?: AbortSignal;
}

/** 生成摘要的可替换实现：返回 undefined 表示失败或没有内容，由调用方回退。 */
export type Summarizer = (request: SummarizeRequest) => Promise<string | undefined>;

export interface ContextBudgetOptions extends Partial<ContextBudgetConfig> {
  /** 测试或嵌入方注入；缺省时 model 模式使用 ctx.resolveProvider。 */
  summarize?: Summarizer;
}

interface SessionState {
  cache?: CacheEntry;
  modelCalls: number;
}

interface ModelEnv {
  model: string;
  summarize?: Summarizer;
  signal?: AbortSignal;
}

export function createContextBudgetPlugin(options: ContextBudgetOptions = {}): Plugin {
  return {
    id: '@once/plugin-context-budget',
    setup(ctx) {
      const config = readConfig(ctx.config, options);
      const lastSeq = new Map<string, number>();
      const states = new Map<string, SessionState>();
      const summarize =
        options.summarize ??
        (config.summarizer === 'model'
          ? createModelSummarizer((model) => ctx.resolveProvider(model), {
              maxInputChars: config.modelMaxInputChars,
              timeoutMs: config.modelTimeoutMs,
            })
          : undefined);

      ctx.subscribe((event) => {
        if (!event.durable || !event.sessionId) return;
        lastSeq.set(
          event.sessionId,
          Math.max(lastSeq.get(event.sessionId) ?? 0, event.seq),
        );
      });

      ctx.on('context.build', async ({ draft, model }, hookCtx) => {
        if (!config.enabled) return;
        const seq = lastSeq.get(hookCtx.sessionId) ?? 0;
        const state = states.get(hookCtx.sessionId) ?? { modelCalls: 0 };
        const env: ModelEnv = {
          model,
          ...(summarize ? { summarize } : {}),
          ...(hookCtx.signal ? { signal: hookCtx.signal } : {}),
        };
        const result = await compressDraftAsync(draft, config, seq, state, env);
        if (!result) return;
        state.cache = result.cache;
        states.set(hookCtx.sessionId, state);
        if (result.cached) return;
        ctx.emit(
          COMPACTED_EVENT,
          {
            dropped: result.dropped,
            estimatedBefore: result.estimatedBefore,
            estimatedAfter: result.estimatedAfter,
            engine: result.engine,
            seq,
          },
          { sessionId: hookCtx.sessionId, durable: false },
        );
      });
    },
  };
}

export default createContextBudgetPlugin();

/** 同步路径：始终使用提取式摘要，供嵌入方与测试直接调用。 */
export function compressDraft(
  draft: ContextDraft,
  config: ContextBudgetConfig,
  seq: number,
  previous?: CacheEntry,
): CompressionResult | undefined {
  const plan = planCompression(draft, config);
  if (!plan) return undefined;
  const key = cacheKey('extractive', seq, plan, config);
  const cached = previous?.key === key;
  const summary = cached ? previous.summary : summarizeDropped(plan.dropped, config.summaryMaxChars);
  const estimatedAfter = applyCompression(draft, config, plan, summary);
  return {
    dropped: plan.dropped.length,
    estimatedBefore: plan.estimatedBefore,
    estimatedAfter,
    cached,
    engine: 'extractive',
    cache: {
      key,
      summary,
      dropped: plan.dropped.length,
      estimatedBefore: plan.estimatedBefore,
      estimatedAfter,
    },
  };
}

/** 异步路径：按配置尝试模型摘要，失败或超出调用预算时回退提取式。 */
export async function compressDraftAsync(
  draft: ContextDraft,
  config: ContextBudgetConfig,
  seq: number,
  state: SessionState,
  env: ModelEnv,
): Promise<CompressionResult | undefined> {
  const plan = planCompression(draft, config);
  if (!plan) return undefined;

  const canUseModel = config.summarizer === 'model' && env.summarize !== undefined;

  // 命中已有摘要直接复用：同 seq/裁剪点不重复调用，即使调用预算已用尽。
  if (canUseModel && state.cache?.key === cacheKey('model', seq, plan, config)) {
    return cachedResult(draft, config, plan, state.cache, 'model');
  }
  if (state.cache?.key === cacheKey('extractive', seq, plan, config)) {
    return cachedResult(draft, config, plan, state.cache, 'extractive');
  }

  const modelAllowed = canUseModel && state.modelCalls < config.maxModelCallsPerSession;

  let summary: string | undefined;
  let engine: SummaryEngine = 'extractive';
  if (modelAllowed && env.summarize) {
    summary = await env.summarize({
      model: env.model,
      messages: plan.dropped,
      maxChars: config.summaryMaxChars,
      ...(env.signal ? { signal: env.signal } : {}),
    });
    if (summary !== undefined) {
      engine = 'model';
      state.modelCalls += 1;
    }
  }
  if (summary === undefined) {
    summary = summarizeDropped(plan.dropped, config.summaryMaxChars);
  }
  const estimatedAfter = applyCompression(draft, config, plan, summary);
  return {
    dropped: plan.dropped.length,
    estimatedBefore: plan.estimatedBefore,
    estimatedAfter,
    cached: false,
    engine,
    cache: {
      key: cacheKey(engine, seq, plan, config),
      summary,
      dropped: plan.dropped.length,
      estimatedBefore: plan.estimatedBefore,
      estimatedAfter,
    },
  };
}

export interface ModelSummarizerOptions {
  maxInputChars?: number;
  timeoutMs?: number;
}

/** 用当前模型的 Provider 生成摘要；超时、abort、空输出都返回 undefined。 */
export function createModelSummarizer(
  resolve: (model: string) => ResolvedProvider | undefined,
  options: ModelSummarizerOptions = {},
): Summarizer {
  const maxInputChars = options.maxInputChars ?? DEFAULT_CONTEXT_BUDGET.modelMaxInputChars;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONTEXT_BUDGET.modelTimeoutMs;

  return async ({ model, messages, maxChars, signal }) => {
    const resolved = resolve(model);
    if (!resolved) return undefined;
    const transcript = renderTranscript(messages, maxInputChars);
    if (transcript === '') return undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = (): void => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const request: ChatRequest = {
        model: resolved.modelId,
        system: [{ id: 'context.budget.summarizer', text: SUMMARIZER_SYSTEM }],
        messages: [
          {
            role: 'user',
            blocks: [
              {
                type: 'text',
                text: `请把以下较早的对话压缩为不超过 ${maxChars} 字符的摘要，保留关键决定、工具调用与未完成事项：\n\n${transcript}`,
              },
            ],
          },
        ],
        tools: [],
      };
      let output = '';
      for await (const event of resolved.provider.stream(request, controller.signal)) {
        if (event.type === 'text') {
          output += event.delta;
          if (output.length >= maxChars) break;
        } else if (event.type === 'finish') {
          break;
        }
      }
      const summary = output.trim().slice(0, maxChars);
      return summary === '' ? undefined : summary;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  };
}

const SUMMARIZER_SYSTEM =
  '你是上下文压缩器。只输出摘要正文，不要复述原文，不要添加建议或额外格式。';

function cachedResult(
  draft: ContextDraft,
  config: ContextBudgetConfig,
  plan: CompressionPlan,
  cache: CacheEntry,
  engine: SummaryEngine,
): CompressionResult {
  const estimatedAfter = applyCompression(draft, config, plan, cache.summary);
  return {
    dropped: plan.dropped.length,
    estimatedBefore: plan.estimatedBefore,
    estimatedAfter,
    cached: true,
    engine,
    cache,
  };
}

export function estimateDraftTokens(
  draft: Pick<ContextDraft, 'system' | 'messages' | 'tools'>,
  charsPerToken: number,
): number {
  let chars = 0;
  for (const section of draft.system) chars += section.text.length;
  for (const tool of draft.tools) chars += JSON.stringify(tool).length;
  for (const message of draft.messages) chars += 8 + messageChars(message.blocks);
  return Math.ceil(chars / Math.max(1, charsPerToken));
}

interface CompressionPlan {
  start: number;
  messageCount: number;
  keptPrefix: Message[];
  dropped: Message[];
  estimatedBefore: number;
}

/** 计算裁剪点；不做任何摘要或调用，供同步/异步两条路径共享。 */
function planCompression(
  draft: ContextDraft,
  config: ContextBudgetConfig,
): CompressionPlan | undefined {
  const estimatedBefore = estimateDraftTokens(draft, config.charsPerToken);
  if (estimatedBefore <= config.maxInputTokens) return undefined;

  const messages = draft.messages;
  if (messages.length <= 1) return undefined;

  const desired = Math.max(0, messages.length - config.keepRecentMessages);
  if (desired === 0) return undefined;
  const userIndices = messages
    .map((message, index) => (message.role === 'user' ? index : -1))
    .filter((index) => index >= 0);
  const selected =
    [...userIndices].reverse().find((index) => index <= desired && index > 0) ??
    userIndices.find((index) => index > desired);
  if (selected === undefined) return undefined;
  const start = selected;

  const prefix = messages.slice(0, start);
  let keptPrefix: Message[] = [];
  let dropped = prefix;
  if (config.keepFirstUser && prefix[0]?.role === 'user') {
    keptPrefix = [prefix[0]];
    dropped = prefix.slice(1);
  }
  if (dropped.length === 0) return undefined;
  return { start, messageCount: messages.length, keptPrefix, dropped, estimatedBefore };
}

function applyCompression(
  draft: ContextDraft,
  config: ContextBudgetConfig,
  plan: CompressionPlan,
  summary: string,
): number {
  const tail = draft.messages.slice(plan.start);
  draft.messages = [...plan.keptPrefix, ...tail];
  draft.system.push({ id: 'context.budget.summary', text: summary });
  return estimateDraftTokens(draft, config.charsPerToken);
}

function cacheKey(
  engine: SummaryEngine,
  seq: number,
  plan: CompressionPlan,
  config: ContextBudgetConfig,
): string {
  return `${engine}:${seq}:${plan.start}:${plan.messageCount}:${config.summaryMaxChars}`;
}

function messageChars(blocks: readonly ContentBlock[]): number {
  let chars = 0;
  for (const block of blocks) {
    if (block.type === 'text' || block.type === 'reasoning') chars += block.text.length;
    else if (block.type === 'tool_call') {
      chars += block.name.length + JSON.stringify(block.input ?? {}).length;
    } else if (block.type === 'tool_result') chars += block.content.length;
  }
  return chars;
}

function summarizeDropped(dropped: readonly Message[], maxChars: number): string {
  const toolCounts = new Map<string, number>();
  let firstUser = '';
  let lastAssistant = '';
  let lastToolResult = '';

  for (const message of dropped) {
    for (const block of message.blocks) {
      if (block.type === 'tool_call') {
        toolCounts.set(block.name, (toolCounts.get(block.name) ?? 0) + 1);
      } else if (block.type === 'tool_result') {
        lastToolResult = block.content;
      }
    }
    if (message.role === 'user' && !firstUser) {
      firstUser = textOf(message.blocks);
    }
    if (message.role === 'assistant') {
      const text = textOf(message.blocks);
      if (text) lastAssistant = text;
    }
  }

  const approx = Math.ceil(
    dropped.reduce((sum, message) => sum + 8 + messageChars(message.blocks), 0) / 4,
  );
  const lines = [`[上下文已压缩] 省略了 ${dropped.length} 条较早消息（约 ${approx} tokens）。`];
  if (firstUser) lines.push(`早期请求：${clip(firstUser, 300)}`);
  if (toolCounts.size > 0) {
    lines.push(
      `已调用工具：${[...toolCounts].map(([name, count]) => `${name}×${count}`).join(', ')}`,
    );
  }
  if (lastToolResult) lines.push(`最近工具结果：${clip(lastToolResult, 300)}`);
  if (lastAssistant) lines.push(`最近助手输出：${clip(lastAssistant, 300)}`);
  return clip(lines.join('\n'), maxChars);
}

/** 把消息摊平成摘要输入；总长度受 maxChars 限制。 */
function renderTranscript(messages: readonly Message[], maxChars: number): string {
  const parts: string[] = [];
  let used = 0;
  for (const message of messages) {
    for (const block of message.blocks) {
      const text = blockText(block);
      if (text === '') continue;
      const remaining = maxChars - used;
      if (remaining <= 0) return parts.join('\n');
      const line = `[${message.role}] ${text}`.slice(0, remaining);
      parts.push(line);
      used += line.length + 1;
    }
  }
  return parts.join('\n');
}

function blockText(block: ContentBlock): string {
  if (block.type === 'text' || block.type === 'reasoning') return block.text;
  if (block.type === 'tool_call') {
    return `调用工具 ${block.name} ${clip(JSON.stringify(block.input ?? {}), 200)}`;
  }
  return `工具结果 ${block.content}`;
}

function textOf(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join(' ')
    .trim();
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
}

function readConfig(
  raw: Readonly<Record<string, unknown>>,
  options: ContextBudgetOptions,
): ContextBudgetConfig {
  return {
    enabled: booleanValue(raw['enabled'], options.enabled ?? DEFAULT_CONTEXT_BUDGET.enabled),
    maxInputTokens: positive(
      raw['maxInputTokens'],
      options.maxInputTokens ?? DEFAULT_CONTEXT_BUDGET.maxInputTokens,
    ),
    keepRecentMessages: positive(
      raw['keepRecentMessages'],
      options.keepRecentMessages ?? DEFAULT_CONTEXT_BUDGET.keepRecentMessages,
    ),
    keepFirstUser: booleanValue(
      raw['keepFirstUser'],
      options.keepFirstUser ?? DEFAULT_CONTEXT_BUDGET.keepFirstUser,
    ),
    summaryMaxChars: positive(
      raw['summaryMaxChars'],
      options.summaryMaxChars ?? DEFAULT_CONTEXT_BUDGET.summaryMaxChars,
    ),
    charsPerToken: positive(
      raw['charsPerToken'],
      options.charsPerToken ?? DEFAULT_CONTEXT_BUDGET.charsPerToken,
    ),
    summarizer:
      raw['summarizer'] === 'model'
        ? 'model'
        : raw['summarizer'] === 'extractive'
          ? 'extractive'
          : (options.summarizer ?? DEFAULT_CONTEXT_BUDGET.summarizer),
    modelMaxInputChars: positive(
      raw['modelMaxInputChars'],
      options.modelMaxInputChars ?? DEFAULT_CONTEXT_BUDGET.modelMaxInputChars,
    ),
    modelTimeoutMs: positive(
      raw['modelTimeoutMs'],
      options.modelTimeoutMs ?? DEFAULT_CONTEXT_BUDGET.modelTimeoutMs,
    ),
    maxModelCallsPerSession: nonNegative(
      raw['maxModelCallsPerSession'],
      options.maxModelCallsPerSession ?? DEFAULT_CONTEXT_BUDGET.maxModelCallsPerSession,
    ),
  };
}

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function nonNegative(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}
