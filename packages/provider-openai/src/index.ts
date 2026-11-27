import type { ChatRequest, Message, Provider, StreamEvent } from '@once-harness/core';
import { isTextBlock, isToolUseBlock } from '@once-harness/core';
import { joinUrl, openEventStream, parseSseStream } from '@once-harness/provider-common';

export interface OpenAiProviderOptions {
  apiKey: string;
  baseUrl?: string;
  /** 单次请求的输出上限，缺省 8192。 */
  maxTokens?: number;
}

type OpenAiMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: Array<{
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }>;
    }
  | { role: 'tool'; tool_call_id: string; content: string };

interface OpenAiDelta {
  content?: string | null;
  reasoning_content?: string | null;
  tool_calls?: Array<{
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

interface OpenAiChunk {
  choices?: Array<{
    delta?: OpenAiDelta;
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * OpenAI Chat Completions 适配器。
 *
 * 兼容任何遵循该协议的网关（DeepSeek、Moonshot、自建代理等），
 * 只需通过 baseUrl 指向对应地址。
 */
export class OpenAiProvider implements Provider {
  readonly id = 'openai';

  constructor(private readonly options: OpenAiProviderOptions) {}

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const baseUrl = this.options.baseUrl ?? 'https://api.openai.com/v1';
    const payload = {
      model: request.model,
      messages: this.toMessages(request),
      stream: true,
      // 不加这项时 OpenAI 不会在流中返回 usage，token 统计会一直是 0。
      stream_options: { include_usage: true },
      max_tokens: request.maxTokens ?? this.options.maxTokens ?? 8192,
      ...(request.tools.length > 0
        ? {
            tools: request.tools.map((tool) => ({
              type: 'function' as const,
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.inputSchema,
              },
            })),
          }
        : {}),
    };

    const body = await openEventStream(joinUrl(baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: { authorization: `Bearer ${this.options.apiKey}` },
      body: JSON.stringify(payload),
      ...(request.signal ? { signal: request.signal } : {}),
    });

    const toolIdByIndex = new Map<number, string>();
    let finishReason = 'stop';

    for await (const event of parseSseStream(body)) {
      if (event.data === '[DONE]') break;

      let chunk: OpenAiChunk;
      try {
        chunk = JSON.parse(event.data) as OpenAiChunk;
      } catch {
        // 少数网关会间歇性发送非 JSON 心跳，忽略而不是中断整轮。
        continue;
      }

      if (chunk.usage) {
        yield {
          type: 'usage',
          inputTokens: chunk.usage.prompt_tokens ?? 0,
          outputTokens: chunk.usage.completion_tokens ?? 0,
        };
      }

      const choice = chunk.choices?.[0];
      if (!choice) continue;

      const delta = choice.delta ?? {};

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        yield { type: 'text_delta', text: delta.content };
      }
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
        yield { type: 'reasoning_delta', text: delta.reasoning_content };
      }

      for (const call of delta.tool_calls ?? []) {
        const index = call.index ?? 0;
        if (call.id) {
          toolIdByIndex.set(index, call.id);
          yield { type: 'tool_use_start', id: call.id, name: call.function?.name ?? '' };
        }
        const id = toolIdByIndex.get(index);
        const partial = call.function?.arguments;
        if (id && typeof partial === 'string' && partial.length > 0) {
          yield { type: 'tool_use_delta', id, json: partial };
        }
      }

      if (typeof choice.finish_reason === 'string') {
        finishReason = choice.finish_reason;
      }
    }

    yield {
      type: 'done',
      stopReason:
        finishReason === 'tool_calls' ? 'tool_use' : finishReason === 'length' ? 'max_tokens' : 'end_turn',
    };
  }

  /**
   * 转换为 OpenAI 消息格式。
   *
   * 关键差异：OpenAI 用独立的 `tool` role 承载每个工具结果，
   * 而内核用一条 `tool` 消息装多个结果，因此需要按 `tool_use_id` 拆开。
   */
  private toMessages(request: ChatRequest): OpenAiMessage[] {
    const messages: OpenAiMessage[] = [{ role: 'system', content: request.system }];

    for (const message of request.messages) {
      messages.push(...this.toMessage(message));
    }
    return messages;
  }

  private toMessage(message: Message): OpenAiMessage[] {
    if (message.role === 'assistant') {
      const text = message.blocks.filter(isTextBlock).map((block) => block.text).join('');
      const calls = message.blocks.filter(isToolUseBlock);
      return [
        {
          role: 'assistant',
          content: text.length > 0 ? text : null,
          ...(calls.length > 0
            ? {
                tool_calls: calls.map((call) => ({
                  id: call.id,
                  type: 'function' as const,
                  function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
                })),
              }
            : {}),
        },
      ];
    }

    if (message.role === 'tool') {
      return message.blocks
        .filter((block) => block.type === 'tool_result')
        .map((block) => ({
          role: 'tool' as const,
          tool_call_id: block.type === 'tool_result' ? block.toolUseId : '',
          content: block.type === 'tool_result' ? block.content : '',
        }));
    }

    const text = message.blocks.filter(isTextBlock).map((block) => block.text).join('');
    return [{ role: message.role === 'system' ? 'system' : 'user', content: text }];
  }
}
