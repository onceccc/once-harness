/** OpenAI 兼容 Chat Completions Provider（含本地模型网关）。 */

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

export interface OpenAIProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  maxTokens?: number;
  models?: ModelInfo[];
  fetchImpl?: typeof fetch;
  headers?: Readonly<Record<string, string>>;
  /** 部分兼容网关不支持 stream_options.include_usage；默认 true。 */
  includeUsage?: boolean;
}

export const OPENAI_PROVIDER_ID = 'openai';

const DEFAULT_MODELS: ModelInfo[] = [
  {
    id: 'gpt-4.1',
    contextWindow: 128_000,
    maxOutputTokens: 32_768,
    supportsTools: true,
    supportsReasoning: true,
  },
  {
    id: 'gpt-4o',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsTools: true,
    supportsReasoning: false,
  },
];

/** 去掉 URL 末尾的斜杠；索引扫描，避免 `/\/+$/` 在长串斜杠上的回溯。 */
function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f) end -= 1;
  return value.slice(0, end);
}

export function createOpenAIProvider(options: OpenAIProviderOptions = {}): Provider {
  const models = options.models ?? DEFAULT_MODELS;
  const baseUrl = trimTrailingSlashes(options.baseUrl ?? 'https://api.openai.com/v1');
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxTokens = options.maxTokens ?? 8192;
  const includeUsage = options.includeUsage ?? true;

  return {
    id: OPENAI_PROVIDER_ID,
    listModels: () => models,
    isConfigured: () => Boolean(options.apiKey || process.env['OPENAI_API_KEY']),
    async *stream(req, signal): AsyncIterable<ProviderEvent> {
      const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY;
      if (!apiKey) {
        throw new Error('缺少 OpenAI API Key（配置 apiKey 或设置 OPENAI_API_KEY）');
      }
      if (signal.aborted) throw abortError();

      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`,
            ...(options.headers ?? {}),
          },
          body: JSON.stringify(buildOpenAIRequest(req, maxTokens, includeUsage)),
          signal,
        });
      } catch (err) {
        if (signal.aborted || isAbortError(err)) throw abortError();
        throw new Error(`OpenAI 请求失败: ${errorMessage(err)}`);
      }

      if (!response.ok) {
        throw new Error(`OpenAI API ${response.status}: ${await readError(response)}`);
      }

      let usage: Usage | undefined;
      let finishReason: 'stop' | 'tool_calls' | 'length' | undefined;
      const toolStates = new Map<
        number,
        { id: string; name: string; started: boolean }
      >();

      for await (const message of readSse(response, signal)) {
        if (message.data === '[DONE]') break;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(message.data) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (payload.error !== undefined) {
          const error = asRecord(payload.error);
          throw new Error(`OpenAI 流错误: ${String(error?.message ?? 'unknown')}`);
        }
        usage = mergeUsage(usage, usageFrom(asRecord(payload.usage)));

        const choices = Array.isArray(payload.choices) ? payload.choices : [];
        const choice = asRecord(choices[0]);
        if (!choice) continue;
        const delta = asRecord(choice.delta);
        if (delta) {
          const reasoning = stringValue(delta.reasoning_content) ?? stringValue(delta.reasoning);
          if (reasoning) yield { type: 'reasoning', index: 0, delta: reasoning };
          const content = stringValue(delta.content);
          if (content) yield { type: 'text', index: 1, delta: content };

          const toolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
          for (const rawCall of toolCalls) {
            const call = asRecord(rawCall);
            if (!call) continue;
            const tcIndex = numberValue(call.index) ?? 0;
            const blockIndex = 2 + tcIndex;
            const fn = asRecord(call.function);
            let state = toolStates.get(tcIndex);
            if (!state) {
              state = { id: '', name: '', started: false };
              toolStates.set(tcIndex, state);
            }
            const id = stringValue(call.id);
            const name = stringValue(fn?.name);
            if (id) state.id = id;
            if (name) state.name = name;

            if (!state.started && (state.id !== '' || state.name !== '')) {
              state.started = true;
              yield {
                type: 'tool_call_start',
                index: blockIndex,
                id: state.id,
                name: state.name,
              };
            }
            const args = stringValue(fn?.arguments);
            if (args) {
              if (!state.started) {
                state.started = true;
                yield {
                  type: 'tool_call_start',
                  index: blockIndex,
                  id: state.id,
                  name: state.name,
                };
              }
              yield {
                type: 'tool_call_delta',
                index: blockIndex,
                id: state.id,
                json: args,
              };
            }
          }
        }

        const reason = stringValue(choice.finish_reason);
        if (reason) finishReason = mapFinishReason(reason);
      }

      if (signal.aborted) throw abortError();
      if (finishReason === undefined) throw new Error('OpenAI 流提前结束（没有 finish_reason）');
      if (usage) yield { type: 'usage', usage };
      yield { type: 'finish', reason: finishReason };
    },
  };
}

export function buildOpenAIRequest(
  req: ChatRequest,
  maxTokens: number,
  includeUsage = true,
): Record<string, unknown> {
  const messages: Array<Record<string, unknown>> = [];
  const systemText = req.system.map((section) => section.text).join('\n\n');
  if (systemText) messages.push({ role: 'system', content: systemText });
  for (const message of req.messages) {
    messages.push(...toOpenAIMessages(message));
  }
  const tools = req.tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
  return {
    model: req.model,
    messages,
    stream: true,
    ...(includeUsage ? { stream_options: { include_usage: true } } : {}),
    ...(maxTokens > 0 ? { max_tokens: maxTokens } : {}),
    ...(tools.length > 0 ? { tools } : {}),
  };
}

function toOpenAIMessages(message: Message): Array<Record<string, unknown>> {
  if (message.role === 'tool') {
    return message.blocks
      .filter((block) => block.type === 'tool_result')
      .map((block) => ({
        role: 'tool',
        tool_call_id: block.callId,
        content: block.content,
      }));
  }

  if (message.role === 'assistant') {
    const text = message.blocks
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('');
    const toolCalls = message.blocks
      .filter((block) => block.type === 'tool_call')
      .map((block) => ({
        id: block.id,
        type: 'function',
        function: {
          name: block.name,
          arguments:
            typeof block.input === 'string' ? block.input : JSON.stringify(block.input ?? {}),
        },
      }));
    if (!text && toolCalls.length === 0) return [];
    return [
      {
        role: 'assistant',
        content: text || null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      },
    ];
  }

  const text = message.blocks
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
  return text ? [{ role: 'user', content: text }] : [];
}

export function createOpenAIPlugin(options: OpenAIProviderOptions = {}): Plugin {
  return {
    id: '@once/plugin-provider-openai',
    setup(ctx) {
      const config = ctx.config;
      const provider = createOpenAIProvider({
        ...options,
        ...(typeof config['apiKey'] === 'string' ? { apiKey: config['apiKey'] } : {}),
        ...(typeof config['baseUrl'] === 'string' ? { baseUrl: config['baseUrl'] } : {}),
        ...(typeof config['maxTokens'] === 'number' ? { maxTokens: config['maxTokens'] } : {}),
        ...(Array.isArray(config['models']) ? { models: config['models'] as ModelInfo[] } : {}),
        ...(typeof config['includeUsage'] === 'boolean'
          ? { includeUsage: config['includeUsage'] }
          : {}),
      });
      ctx.registerProvider(provider);
    },
  };
}

export const openaiPlugin = createOpenAIPlugin();

export default openaiPlugin;

function usageFrom(raw: Record<string, unknown> | undefined): Usage | undefined {
  if (!raw) return undefined;
  const inputTokens = numberValue(raw.prompt_tokens);
  const outputTokens = numberValue(raw.completion_tokens);
  const totalTokens = numberValue(raw.total_tokens);
  const details = asRecord(raw.prompt_tokens_details);
  const cacheReadTokens = details ? numberValue(details.cached_tokens) : undefined;
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    cacheReadTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined
      ? { totalTokens }
      : inputTokens !== undefined || outputTokens !== undefined
        ? { totalTokens: (inputTokens ?? 0) + (outputTokens ?? 0) }
        : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
  };
}

function mergeUsage(base: Usage | undefined, next: Usage | undefined): Usage | undefined {
  if (!base) return next;
  if (!next) return base;
  return { ...base, ...next };
}

function mapFinishReason(reason: string): 'stop' | 'tool_calls' | 'length' {
  if (reason === 'tool_calls' || reason === 'function_call') return 'tool_calls';
  if (reason === 'length') return 'length';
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

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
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
