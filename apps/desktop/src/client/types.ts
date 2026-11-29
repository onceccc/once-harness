/**
 * 渲染层使用的协议数据形状（本地声明，避免引入任何 Node/宿主运行时）。
 * 与 kernel 的消息/事件契约保持一致；只在类型层重复，不复制逻辑。
 */

export type SessionStatus = 'idle' | 'running' | 'interrupted';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; callId: string; content: string; isError?: boolean };

export interface Message {
  role: 'user' | 'assistant' | 'tool';
  blocks: ContentBlock[];
}

export interface ApprovalTool {
  name: string;
  description?: string;
  annotations?: {
    readOnly?: boolean;
    destructive?: boolean;
    risk?: 'low' | 'medium' | 'high';
  };
}

export interface ApprovalPreview {
  title: string;
  detail?: string;
  diff?: string;
}

export interface ApprovalView {
  requestId: string;
  turnId: string;
  callId: string;
  tool: ApprovalTool;
  input: unknown;
  preview?: ApprovalPreview;
  risk?: string;
}

export interface ApprovalResponse {
  allowed: boolean;
  scope?: 'once' | 'session';
  reason?: string;
}

export interface SessionSnapshot {
  messages: readonly Message[];
  status: SessionStatus;
  seq: number;
  pendingApproval?: ApprovalView;
}

export interface PluginConfigField {
  key: string;
  label: string;
  type: 'string' | 'text' | 'number' | 'boolean' | 'select' | 'json';
  description?: string;
  placeholder?: string;
  secret?: boolean;
  default?: string | number | boolean;
  options?: readonly { value: string; label: string }[];
}

export interface PluginInfo {
  id: string;
  state: string;
  source?: string;
  lastError?: string;
  builtin?: boolean;
  config?: readonly PluginConfigField[];
}

export interface CapabilitySnapshot {
  tools: readonly string[];
  providers: readonly string[];
  commands: readonly string[];
}

export interface InitializeResult {
  protocolVersion: number;
  server: { name: string; version: string };
  plugins: PluginInfo[];
  capabilities: CapabilitySnapshot;
}

export interface SessionSummary {
  id: string;
  cwd: string;
  model: string;
  createdAt: number;
  updatedAt: number;
}

export interface SubscribeResult {
  snapshot: SessionSnapshot;
  tools: unknown;
  model: string;
}

export interface ModelInfo {
  id: string;
  contextWindow: number;
  maxOutputTokens?: number;
  supportsTools: boolean;
  supportsReasoning?: boolean;
}

/** 模型目录与 Provider 引导的渲染层形状；与 protocol 的结果类型保持一致。 */
export interface ProviderModels {
  provider: string;
  configured: boolean;
  models: ModelInfo[];
}

export interface ModelsListResult {
  providers: ProviderModels[];
  defaultModel: string;
}

export interface ProviderSetupInput {
  provider: 'anthropic' | 'openai' | 'custom';
  apiKey: string;
  baseUrl?: string;
  model?: string;
}

export interface ProviderSetupResult {
  configPath: string;
  model: string;
  keyName: string;
}

/** 只覆盖渲染层消费的字段；未知字段允许存在。 */
export interface SessionEvent {
  type: string;
  sessionId: string;
  seq?: number;
  turnId?: string;
  index?: number;
  delta?: string;
  id?: string;
  name?: string;
  json?: string;
  call?: { id: string; name: string; input: unknown };
  callId?: string;
  input?: { text?: string };
  decision?: { action: 'allow' | 'ask' | 'deny'; reason?: string };
  message?: Message;
  content?: string;
  isError?: boolean;
  reason?: string;
  error?: string;
  cwd?: string;
  model?: string;
}
