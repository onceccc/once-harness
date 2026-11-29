/** Anthropic Messages API Provider。 */

import type {
  ChatRequest,
  Message,
  ModelInfo,
  Plugin,
  Provider,
  ProviderEvent,
  Usage,
} from '@once/plugin-sdk';
import { abortError, readSse } from './sse.js';

export interface AnthropicProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  maxTokens?: number;
  anthropicVersion?: string;
  models?: ModelInfo[];
  fetchImpl?: typeof fetch;
  headers?: Readonly<Record<string, string>>;
}

export const ANTHROPIC_PROVIDER_ID = 'anthropic';

const DEFAULT_MODELS: ModelInfo[] = [
  {
    id: 'claude-sonnet-5-5',
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    supportsTools: true,
    supportsReasoning: true,
  },
  {
    id: 'claude-opus-5-5',
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    supportsTools: true,
    supportsReasoning: true,
  },
  {
    id: 'claude-haiku-5-5',
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    supportsTools: true,
    supportsReasoning: true,
  },
  {
    id: 'claude-fable-5-2',
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    supportsTools: true,
    supportsReasoning: true,
  },
];

/** 去掉 URL 末尾的斜杠；索引扫描，避免 `/\/+$/` 在长串斜杠上的回溯。 */
function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f) end -= 1;
  return value.slice(0, end);
}

export function createAnthropicProvider(options: AnthropicProviderOptions = {}): Provider {
  const models = options.models ?? DEFAULT_MODELS;
  const baseUrl = trimTrailingSlashes(options.baseUrl ?? 'https://api.anthropic.com');
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxTokens = options.maxTokens ?? 8192;

  return {
    id: ANTHROPIC_PROVIDER_ID,
    listModels: () => models,
    isConfigured: () => Boolean(options.apiKey || process.env['ANTHROPIC_API_KEY']),
    async *stream(req, signal): AsyncIterable<ProviderEvent> {
      const apiKey = options.apiKey ?? process.env.ANTHROPIC_API_KEY;
      if (!apiKey) {
        throw new Error('缺少 Anthropic API Key（配置 apiKey 或设置 ANTHROPIC_API_KEY）');
      }
      if (signal.aborted) throw abortError();

      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}/v1/messages`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': options.anthropicVersion ?? '2023-06-01',
            ...(options.headers ?? {}),
          },
          body: JSON.stringify(buildAnthropicRequest(req, maxTokens)),
          signal,
        });
      } catch (err) {
        if (signal.aborted || isAbortError(err)) throw abortError();
        throw new Error(`Anthropic 请求失败: ${errorMessage(err)}`);
      }

      if (!response.ok) {
        throw new Error(`Anthropic API ${response.status}: ${await readError(response)}`);
      }

      let usage: Usage | undefined;
      let finishReason: 'stop' | 'tool_calls' | 'length' | undefined;
      const toolIds = new Map<number, string>();

      for await (const message of readSse(response, signal)) {
        if (message.data === '[DONE]') break;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(message.data) as Record<string, unknown>;
        } catch {
          continue;
        }
        const type = typeof payload.type === 'string' ? payload.type : message.event;

        if (type === 'message_start') {
          const start = asRecord(payload.message);
          usage = mergeUsage(usage, usageFrom(asRecord(start?.usage)));
          continue;
        }
        if (type === 'content_block_start') {
          const index = numberValue(payload.index) ?? 0;
          const block = asRecord(payload.content_block);
          if (!block) continue;
          if (block.type === 'tool_use') {
            const id = typeof block.id === 'string' ? block.id : '';
            const name = typeof block.name === 'string' ? block.name : '';
            if (id) toolIds.set(index, id);
            yield { type: 'tool_call_start', index, id, name };
          } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
            if (block.thinking.length > 0) {
              yield { type: 'reasoning', index, delta: block.thinking };
            }
          } else if (block.type === 'text' && typeof block.text === 'string') {
            if (block.text.length > 0) yield { type: 'text', index, delta: block.text };
          }
          continue;
        }
        if (type === 'content_block_delta') {
          const index = numberValue(payload.index) ?? 0;
          const delta = asRecord(payload.delta);
          if (!delta) continue;
          if (delta.type === 'text_delta' && typeof delta.text === 'string') {
            yield { type: 'text', index, delta: delta.text };
          } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            yield { type: 'reasoning', index, delta: delta.thinking };
          } else if (delta.type === 'input_json_delta') {
            yield {
              type: 'tool_call_delta',
              index,
              id: toolIds.get(index) ?? '',
              json: typeof delta.partial_json === 'string' ? delta.partial_json : '',
            };
          }
          continue;
        }
        if (type === 'message_delta') {
          usage = mergeUsage(usage, usageFrom(asRecord(payload.usage)));
          const delta = asRecord(payload.delta);
          if (typeof delta?.stop_reason === 'string') {
            finishReason = mapStopReason(delta.stop_reason);
          }
          continue;
        }
        if (type === 'message_stop') {
          if (usage) yield { type: 'usage', usage };
          yield { type: 'finish', reason: finishReason ?? 'stop' };
          return;
        }
        if (type === 'error') {
          const error = asRecord(payload.error);
          throw new Error(`Anthropic 流错误: ${String(error?.message ?? 'unknown')}`);
        }
      }

      if (signal.aborted) throw abortError();
      throw new Error('Anthropic 流提前结束（没有 message_stop）');
    },
  };
}

export function buildAnthropicRequest(req: ChatRequest, maxTokens: number): Record<string, unknown> {
  const system = req.system.map((section) => ({
    type: 'text',
    text: section.text,
    ...(section.cache ? { cache_control: { type: 'ephemeral' } } : {}),
  }));
  const tools = req.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
  }));
  return {
    model: req.model,
    max_tokens: maxTokens,
    stream: true,
    ...(system.length > 0 ? { system } : {}),
    messages: toAnthropicMessages(req.messages),
    ...(tools.length > 0 ? { tools } : {}),
  };
}

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: unknown[];
}

function toAnthropicMessages(messages: readonly Message[]): AnthropicMessage[] {
  const result: AnthropicMessage[] = [];
  for (const message of messages) {
    const content = toAnthropicContent(message);
    if (content.length === 0) continue;
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const previous = result[result.length - 1];
    if (previous && previous.role === role) previous.content.push(...content);
    else result.push({ role, content });
  }
  return result;
}

function toAnthropicContent(message: Message): unknown[] {
  const content: unknown[] = [];
  for (const block of message.blocks) {
    if (block.type === 'text' && block.text.length > 0) {
      content.push({ type: 'text', text: block.text });
    } else if (block.type === 'tool_call') {
      content.push({
        type: 'tool_use',
        id: block.id,
        name: block.name,
        input: isRecord(block.input) ? block.input : {},
      });
    } else if (block.type === 'tool_result') {
      content.push({
        type: 'tool_result',
        tool_use_id: block.callId,
        content: block.content,
        ...(block.isError ? { is_error: true } : {}),
      });
    }
  }
  return content;
}

export function createAnthropicPlugin(options: AnthropicProviderOptions = {}): Plugin {
  return {
    id: '@once/plugin-provider-anthropic',
    setup(ctx) {
      const config = ctx.config;
      const provider = createAnthropicProvider({
        ...options,
        ...(typeof config['apiKey'] === 'string' ? { apiKey: config['apiKey'] } : {}),
        ...(typeof config['baseUrl'] === 'string' ? { baseUrl: config['baseUrl'] } : {}),
        ...(typeof config['maxTokens'] === 'number' ? { maxTokens: config['maxTokens'] } : {}),
        ...(Array.isArray(config['models']) ? { models: config['models'] as ModelInfo[] } : {}),
      });
      ctx.registerProvider(provider);
    },
  };
}

export const anthropicPlugin = createAnthropicPlugin();

export default anthropicPlugin;

function usageFrom(raw: Record<string, unknown> | undefined): Usage | undefined {
  if (!raw) return undefined;
  const inputTokens = numberValue(raw.input_tokens);
  const outputTokens = numberValue(raw.output_tokens);
  const cacheReadTokens = numberValue(raw.cache_read_input_tokens);
  const cacheWriteTokens = numberValue(raw.cache_creation_input_tokens);
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(inputTokens !== undefined || outputTokens !== undefined
      ? { totalTokens: (inputTokens ?? 0) + (outputTokens ?? 0) }
      : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

function mergeUsage(base: Usage | undefined, next: Usage | undefined): Usage | undefined {
  if (!base) return next;
  if (!next) return base;
  const merged: Usage = { ...base, ...next };
  if (merged.inputTokens !== undefined || merged.outputTokens !== undefined) {
    merged.totalTokens = (merged.inputTokens ?? 0) + (merged.outputTokens ?? 0);
  }
  return merged;
}

function mapStopReason(reason: string): 'stop' | 'tool_calls' | 'length' {
  if (reason === 'tool_use') return 'tool_calls';
  if (reason === 'max_tokens') return 'length';
  return 'stop';
}

async function readError(response: Response): Promise<string> {
  let text = '';
  try {
    text = await response.text();
  } catch {
    return `HTTP ${response.status}`;
  }
  try {
    const parsed = JSON.parse(text) as { error?: { type?: unknown; message?: unknown } };
    const type = typeof parsed.error?.type === 'string' ? parsed.error.type : '';
    const message = typeof parsed.error?.message === 'string' ? parsed.error.message : text;
    return `${type ? `${type}: ` : ''}${message}`.slice(0, 800);
  } catch {
    return text.slice(0, 800) || `HTTP ${response.status}`;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
