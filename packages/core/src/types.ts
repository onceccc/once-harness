/**
 * 归一化消息模型。
 *
 * 设计约束：所有 Provider 都必须把各自厂商的响应转换成本文件定义的结构，
 * 上层（循环、上下文、持久化）只认这套结构。新增厂商不需要改动此处。
 */

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean };

export interface Message {
  id: string;
  role: Role;
  blocks: ContentBlock[];
  createdAt: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export const EMPTY_USAGE: Usage = { inputTokens: 0, outputTokens: 0 };

/** 工具风险等级，决定默认权限判定走向。 */
export type RiskLevel = 'safe' | 'ask' | 'dangerous';

export type SchemaPropertyType = 'string' | 'number' | 'boolean' | 'array' | 'object';

export interface SchemaProperty {
  type: SchemaPropertyType;
  description?: string;
  enum?: readonly unknown[];
  items?: SchemaProperty;
  default?: unknown;
}

/**
 * 工具入参 schema 的受支持子集。
 *
 * 刻意不支持完整 JSON Schema：内核只需要「够校验模型给出的参数」，
 * 保留子集可以避免引入第三方 schema 校验库，也让 provider 适配层的转换保持简单。
 */
export interface InputSchema {
  type: 'object';
  properties?: Record<string, SchemaProperty>;
  required?: readonly string[];
  additionalProperties?: boolean;
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: InputSchema;
}

/** 模型请求的一次工具调用。 */
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResult {
  content: string;
  isError?: boolean;
  metadata?: Record<string, unknown>;
}

export function isToolUseBlock(block: ContentBlock): block is { type: 'tool_use'; id: string; name: string; input: unknown } {
  return block.type === 'tool_use';
}

export function isTextBlock(block: ContentBlock): block is { type: 'text'; text: string } {
  return block.type === 'text';
}
