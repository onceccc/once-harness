/** 上下文预算：把较早消息替换为提取式摘要（只改视图，不改事件日志）。 */

import {
  definePlugin,
  type ContextDraft,
  type ContentBlock,
  type Message,
  type Plugin,
} from '@once/plugin-sdk';

export interface ContextBudgetConfig {
  enabled: boolean;
  maxInputTokens: number;
  keepRecentMessages: number;
  keepFirstUser: boolean;
  summaryMaxChars: number;
  charsPerToken: number;
}

export const DEFAULT_CONTEXT_BUDGET: ContextBudgetConfig = {
  enabled: true,
  maxInputTokens: 100_000,
  keepRecentMessages: 8,
  keepFirstUser: true,
  summaryMaxChars: 2000,
  charsPerToken: 4,
};

export const COMPACTED_EVENT = 'plugin:@once/plugin-context-budget:compacted';

interface CacheEntry {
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
  cache: CacheEntry;
}

export function createContextBudgetPlugin(options: Partial<ContextBudgetConfig> = {}): Plugin {
  return {
    id: '@once/plugin-context-budget',
    setup(ctx) {
      const config = readConfig(ctx.config, options);
      const lastSeq = new Map<string, number>();
      const cache = new Map<string, CacheEntry>();

      ctx.subscribe((event) => {
        if (!event.durable || !event.sessionId) return;
        lastSeq.set(
          event.sessionId,
          Math.max(lastSeq.get(event.sessionId) ?? 0, event.seq),
        );
      });

      ctx.on('context.build', ({ draft }, hookCtx) => {
        if (!config.enabled) return;
        const seq = lastSeq.get(hookCtx.sessionId) ?? 0;
        const result = compressDraft(draft, config, seq, cache.get(hookCtx.sessionId));
        if (!result) return;
        cache.set(hookCtx.sessionId, result.cache);
        if (result.cached) return;
        ctx.emit(
          COMPACTED_EVENT,
          {
            dropped: result.dropped,
            estimatedBefore: result.estimatedBefore,
            estimatedAfter: result.estimatedAfter,
            seq,
          },
          { sessionId: hookCtx.sessionId, durable: false },
        );
      });
    },
  };
}

export default createContextBudgetPlugin();

/** 原地修改 draft；返回 undefined 表示不压缩。 */
export function compressDraft(
  draft: ContextDraft,
  config: ContextBudgetConfig,
  seq: number,
  previous?: CacheEntry,
): CompressionResult | undefined {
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
  const tail = messages.slice(start);
  let keptPrefix: Message[] = [];
  let dropped = prefix;
  if (config.keepFirstUser && prefix[0]?.role === 'user') {
    keptPrefix = [prefix[0]];
    dropped = prefix.slice(1);
  }
  if (dropped.length === 0) return undefined;

  const key = `${seq}:${start}:${messages.length}:${config.summaryMaxChars}`;
  const cached = previous?.key === key;
  const summary = cached
    ? previous.summary
    : summarize(dropped, config.summaryMaxChars);

  draft.messages = [...keptPrefix, ...tail];
  draft.system.push({ id: 'context.budget.summary', text: summary });
  const estimatedAfter = estimateDraftTokens(draft, config.charsPerToken);

  return {
    dropped: dropped.length,
    estimatedBefore,
    estimatedAfter,
    cached,
    cache: {
      key,
      summary,
      dropped: dropped.length,
      estimatedBefore,
      estimatedAfter,
    },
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

function summarize(dropped: readonly Message[], maxChars: number): string {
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
  options: Partial<ContextBudgetConfig>,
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
  };
}

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}
