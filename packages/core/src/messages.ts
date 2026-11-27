import type { ContentBlock, Message, ToolCall, ToolResult } from './types';
import { newId } from './utils';

export function createMessage(role: Message['role'], blocks: ContentBlock[]): Message {
  return { id: newId('msg'), role, blocks, createdAt: Date.now() };
}

export function userMessage(text: string): Message {
  return createMessage('user', [{ type: 'text', text }]);
}

export function assistantMessage(blocks: ContentBlock[]): Message {
  return createMessage('assistant', blocks);
}

/**
 * 把所有工具结果合并为一条 `tool` 消息。
 *
 * 归一化后统一用 `tool` 角色承载结果，由 Provider 适配层翻译成各厂商要求的结构
 * （例如 Anthropic 要求结果置于 user 消息内）。这样可以避免内核感知厂商差异。
 */
export function toolResultMessage(entries: Array<{ call: ToolCall; result: ToolResult }>): Message {
  const blocks: ContentBlock[] = entries.map(({ call, result }) => ({
    type: 'tool_result',
    toolUseId: call.id,
    content: result.content,
    ...(result.isError === true ? { isError: true } : {}),
  }));
  return createMessage('tool', blocks);
}
