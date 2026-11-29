/** 协议方法的结果类型；客户端只依赖这些类型与 JSON-RPC 信封。 */

import type { PluginState } from '@once/host';

export interface PluginStatus {
  id: string;
  state: PluginState['state'];
  source?: string;
  lastError?: string;
  /** false 表示来自用户安装目录，可通过 plugin.remove 删除。 */
  builtin: boolean;
}

export interface CapabilitySnapshot {
  tools: string[];
  providers: string[];
  commands: string[];
}

export interface ModelInfo {
  id: string;
  contextWindow: number;
  maxOutputTokens?: number;
  supportsTools: boolean;
  supportsReasoning?: boolean;
}

export interface ProviderModels {
  provider: string;
  /** false 表示 Provider 插件已装载但缺少凭据。 */
  configured: boolean;
  models: ModelInfo[];
}

/** `models.list` 结果；客户端据此渲染模型选择器。 */
export interface ModelsListResult {
  providers: ProviderModels[];
  defaultModel: string;
}

export interface InitializeResult {
  protocolVersion: number;
  server: { name: string; version: string };
  plugins: PluginStatus[];
  capabilities: CapabilitySnapshot;
}

export interface PluginListResult {
  plugins: PluginStatus[];
  capabilities: CapabilitySnapshot;
}

export interface PluginActionResult {
  state: PluginState['state'];
  plugin: PluginStatus;
  capabilities: CapabilitySnapshot;
}

export interface ClientInfo {
  name: string;
  version?: string;
  capabilities?: string[];
}

export interface InitializeParams {
  protocolVersion: number;
  client?: ClientInfo;
}
