import type { Message, ToolSpec } from './types';

export interface ChatRequest {
  model: string;
  /** 系统提示词，已由 ContextManager 组装完毕，Provider 不得修改。 */
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  maxTokens?: number;
  signal?: AbortSignal;
}

/**
 * 厂商无关的流事件。
 *
 * 工具调用采用「开始 + 增量 JSON 拼接」的形式，因为各厂商在流式场景下都无法
 * 一次性给出完整参数对象；由内核负责拼接与解析。
 */
export type StreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'tool_use_start'; id: string; name: string }
  | { type: 'tool_use_delta'; id: string; json: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'done'; stopReason: 'end_turn' | 'tool_use' | 'max_tokens' };

export interface Provider {
  readonly id: string;
  stream(request: ChatRequest): AsyncIterable<StreamEvent>;
}
