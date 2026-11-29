/** Provider 契约：只搬运增量，不解析工具参数、不执行工具。 */

import type { Message, Usage } from './messages.js';
import type { ToolSpec } from './tool.js';

export interface ModelInfo {
  id: string;
  contextWindow: number;
  maxOutputTokens?: number;
  supportsTools: boolean;
  supportsReasoning?: boolean;
}

export interface PromptSection {
  id: string;
  text: string;
  cache?: boolean;
}

export interface ChatRequest {
  model: string;
  system: PromptSection[];
  messages: Message[];
  tools: ToolSpec[];
}

export type ProviderEvent =
  | { type: 'text'; index: number; delta: string }
  | { type: 'reasoning'; index: number; delta: string }
  | { type: 'tool_call_start'; index: number; id: string; name: string }
  | { type: 'tool_call_delta'; index: number; id: string; json: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'finish'; reason: 'stop' | 'tool_calls' | 'length' };

export interface Provider {
  readonly id: string;
  listModels(): ModelInfo[];
  /** 是否已有可用凭据；缺省视为已配置（如进程隔离插件自管的 Provider）。 */
  isConfigured?(): boolean;
  stream(req: ChatRequest, signal: AbortSignal): AsyncIterable<ProviderEvent>;
}
