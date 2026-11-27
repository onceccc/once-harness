import type { ChatRequest, Message, Provider, StreamEvent } from '@once-harness/core';
import { isTextBlock, isToolUseBlock } from '@once-harness/core';
import { joinUrl, openEventStream, parseSseStream } from '@once-harness/provider-common';

export interface AnthropicProviderOptions {
  apiKey: string;
  baseUrl?: string;
  maxTokens?: number;
  /** API 版本头，缺省为 2023-06-01。 */
  version?: string;
}

type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicBlock[];
}

interface AnthropicStreamEvent {
  type: string;
  index?: number;
  content_block?: { type: string; id?: string; name?: string };
  delta?: {
    type?: string;
    text?: string;
    partial_json?: string;
    thinking?: string;
    stop_reason?: string | null;
  };
  usage?: { input_tokens?: number; output_tokens?: number };
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
}

/**
 * Anthropic Messages API 适配器。
 *
 * 与 OpenAI 的两处关键差异：
 * 1. 系统提示词是独立字段，不放进 messages。
 * 2. 工具结果必须作为 user 消息内的 `tool_result` 块，且 user/assistant 必须交替出现。
 */
export class AnthropicProvider implements Provider {
  readonly id = 'anthropic';

  constructor(private readonly options: AnthropicProviderOptions) {}

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const baseUrl = this.options.baseUrl ?? 'https://api.anthropic.com/v1';
    const payload = {
      model: request.model,
      system: request.system,
      messages: this.toMessages(request.messages),
      max_tokens: request.maxTokens ?? this.options.maxTokens ?? 8192,
      stream: true,
      ...(request.tools.length > 0
        ? {
            tools: request.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.inputSchema,
            })),
          }
        : {}),
    };

    const body = await openEventStream(joinUrl(baseUrl, '/messages'), {
      method: 'POST',
      headers: {
        'x-api-key': this.options.apiKey,
        'anthropic-version': this.options.version ?? '2023-06-01',
      },
      body: JSON.stringify(payload),
      ...(request.signal ? { signal: request.signal } : {}),
    });

    // 必须是请求级局部变量：Anthropic 的 input_json_delta 只带 block index，
    // 需要靠 content_block_start 时的映射还原出 tool_use id。若提到模块级会跨请求串味。
    const toolIdByIndex = new Map<number, string>();
    let stopReason: 'end_turn' | 'tool_use' | 'max_tokens' = 'end_turn';
    let outputTokens = 0;

    for await (const event of parseSseStream(body)) {
      let payloadEvent: AnthropicStreamEvent;
      try {
        payloadEvent = JSON.parse(event.data) as AnthropicStreamEvent;
      } catch {
        continue;
      }

      switch (payloadEvent.type) {
        case 'message_start': {
          const inputTokens = payloadEvent.message?.usage?.input_tokens ?? 0;
          yield { type: 'usage', inputTokens, outputTokens: 0 };
          break;
        }

        case 'content_block_start': {
          const block = payloadEvent.content_block;
          if (block?.type === 'tool_use' && block.id) {
            toolIdByIndex.set(payloadEvent.index ?? 0, block.id);
            yield { type: 'tool_use_start', id: block.id, name: block.name ?? '' };
          }
          break;
        }

        case 'content_block_delta': {
          const delta = payloadEvent.delta;
          if (!delta) break;
          if (delta.type === 'text_delta' && typeof delta.text === 'string') {
            yield { type: 'text_delta', text: delta.text };
          } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            // 通过 index 关联到对应的 tool_use 块；这里用最近一次 start 的 id 不严谨，
            // 因此额外维护 index -> id 映射（见下方 toolIdByIndex）。
            const id = toolIdByIndex.get(payloadEvent.index ?? 0);
            if (id) yield { type: 'tool_use_delta', id, json: delta.partial_json };
          } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            yield { type: 'reasoning_delta', text: delta.thinking };
          }
          break;
        }

        case 'message_delta': {
          const reason = payloadEvent.delta?.stop_reason;
          if (reason === 'tool_use') stopReason = 'tool_use';
          else if (reason === 'max_tokens') stopReason = 'max_tokens';
          else if (reason === 'end_turn') stopReason = 'end_turn';
          outputTokens = payloadEvent.usage?.output_tokens ?? outputTokens;
          break;
        }

        default:
          break;
      }
    }

    if (outputTokens > 0) {
      yield { type: 'usage', inputTokens: 0, outputTokens };
    }
    yield { type: 'done', stopReason };
  }

  /**
   * 转换为 Anthropic 消息格式。
   *
   * 连续同角色必须合并：Anthropic 会直接拒绝非交替的消息序列。
   * 典型场景是「工具结果（user）紧跟用户追问（user）」。
   */
  private toMessages(messages: readonly Message[]): AnthropicMessage[] {
    const output: AnthropicMessage[] = [];

    const push = (role: 'user' | 'assistant', blocks: AnthropicBlock[]): void => {
      if (blocks.length === 0) return;
      const last = output[output.length - 1];
      if (last && last.role === role) {
        last.content.push(...blocks);
        return;
      }
      output.push({ role, content: blocks });
    };

    for (const message of messages) {
      if (message.role === 'system') continue; // 已由 system 字段承载

      if (message.role === 'assistant') {
        const blocks: AnthropicBlock[] = [];
        for (const block of message.blocks) {
          if (isTextBlock(block) && block.text.length > 0) {
            blocks.push({ type: 'text', text: block.text });
          } else if (isToolUseBlock(block)) {
            blocks.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input ?? {} });
          }
        }
        push('assistant', blocks);
        continue;
      }

      if (message.role === 'tool') {
        const blocks: AnthropicBlock[] = [];
        for (const block of message.blocks) {
          if (block.type !== 'tool_result') continue;
          blocks.push({
            type: 'tool_result',
            tool_use_id: block.toolUseId,
            content: block.content,
            ...(block.isError === true ? { is_error: true } : {}),
          });
        }
        push('user', blocks);
        continue;
      }

      const text = message.blocks.filter(isTextBlock).map((block) => block.text).join('');
      if (text.length > 0) push('user', [{ type: 'text', text }]);
    }

    return output;
  }
}
