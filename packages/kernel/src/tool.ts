/** 工具契约。 */

import type { JsonSchema } from './schema.js';
import type { Logger } from './utils.js';

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolAnnotations {
  readOnly?: boolean;
  destructive?: boolean;
  risk?: 'low' | 'medium' | 'high';
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: ToolAnnotations;
}

export interface ToolContext {
  readonly sessionId: string;
  readonly callId: string;
  readonly cwd: string;
  readonly signal: AbortSignal;
  readonly log: Logger;
}

export interface ToolResult {
  content: string;
  isError?: boolean;
  data?: unknown;
}

export interface ToolPreview {
  title: string;
  detail?: string;
  diff?: string;
}

export interface Tool extends ToolSpec {
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
  preview?(input: unknown, ctx: ToolContext): Promise<ToolPreview>;
}
