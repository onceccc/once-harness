/**
 * 桌面 UI 插件契约。
 *
 * shell 提供只读快照与动作；workbench 只消费这些结构，不接触协议、
 * WebSocket token、Node 或 Electron。
 */

export type SidebarTab = 'sessions' | 'plugins';
export type UiSessionStatus = 'idle' | 'running' | 'interrupted';
export type UiToolStatus = 'streaming' | 'requested' | 'running' | 'done' | 'error';

export type UiContentBlock =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; callId: string; content: string; isError?: boolean };

export interface UiMessage {
  role: 'user' | 'assistant' | 'tool';
  blocks: readonly UiContentBlock[];
}

export interface UiToolCard {
  callId: string;
  name: string;
  input?: unknown;
  inputJson: string;
  status: UiToolStatus;
  result?: string;
  decision?: string;
}

export type UiTimelineEntry =
  | { kind: 'user'; key: string; text: string }
  | {
      kind: 'assistant';
      key: string;
      text: string;
      reasoning: string;
      streaming: boolean;
    }
  | { kind: 'tool'; key: string; card: UiToolCard };

export interface UiSessionSummary {
  id: string;
  cwd: string;
  model: string;
  createdAt: number;
  updatedAt: number;
}

/** 插件在 package.json `harness.config` 中声明的可配置项，由壳层校验后交给 workbench 渲染。 */
export type UiPluginConfigType = 'string' | 'text' | 'number' | 'boolean' | 'select' | 'json';

export interface UiPluginConfigOption {
  value: string;
  label: string;
}

export interface UiPluginConfigField {
  key: string;
  label: string;
  type: UiPluginConfigType;
  description?: string;
  placeholder?: string;
  secret?: boolean;
  default?: string | number | boolean;
  options?: readonly UiPluginConfigOption[];
}

export interface UiPluginInfo {
  id: string;
  state: string;
  source?: string;
  lastError?: string;
  builtin?: boolean;
  /** 非空表示插件可配置，插件行显示设置按钮。 */
  config?: readonly UiPluginConfigField[];
}

export interface UiApprovalTool {
  name: string;
  description?: string;
  annotations?: {
    readOnly?: boolean;
    destructive?: boolean;
    risk?: 'low' | 'medium' | 'high';
  };
}

export interface UiApprovalPreview {
  title: string;
  detail?: string;
  diff?: string;
}

export interface UiApprovalView {
  requestId: string;
  turnId: string;
  callId: string;
  tool: UiApprovalTool;
  input: unknown;
  preview?: UiApprovalPreview;
  risk?: string;
}

export interface UiModelInfo {
  id: string;
  contextWindow: number;
  maxOutputTokens?: number;
  supportsTools: boolean;
  supportsReasoning?: boolean;
}

export interface UiProviderModels {
  provider: string;
  configured: boolean;
  models: readonly UiModelInfo[];
}

/** 会话视图：messages 保序，timeline 只是派生的便捷视图。 */
export interface UiSessionView {
  id: string;
  cwd: string;
  model: string;
  status: UiSessionStatus;
  seq: number;
  messages: readonly UiMessage[];
  timeline: readonly UiTimelineEntry[];
}

/** 不向渲染层暴露 endpoint token。 */
export interface UiHostState {
  state: string;
  restarts: number;
  lastError?: string;
  pid?: number;
}

export interface UiSetupState {
  open: boolean;
  busy: boolean;
  error: string;
}

export interface UiDocsState {
  openId?: string;
  loaded: boolean;
  markdown: string;
  error: string;
}

/** 插件设置页：values 是用户配置中的原始值，缺省值由字段 default 补齐。 */
export interface UiPluginSettingsState {
  openId?: string;
  loaded: boolean;
  saving: boolean;
  saved: boolean;
  values: Readonly<Record<string, unknown>>;
  error: string;
}

export interface UiState {
  appVersion: string;
  dataDir: string;
  host: UiHostState;
  connected: boolean;
  connecting: boolean;
  protocolVersion: number;
  session?: UiSessionView;
  sessions: readonly UiSessionSummary[];
  plugins: readonly UiPluginInfo[];
  approval?: UiApprovalView;
  banner: string;
  modelCatalog: readonly UiProviderModels[];
  defaultModel: string;
  selectedModel: string;
  setup: UiSetupState;
  docs: UiDocsState;
  settings: UiPluginSettingsState;
  sidebarTab: SidebarTab;
}

/** workbench 提交的原始表单值；校验与副作用留在 shell。 */
export interface UiSetupInput {
  provider: 'anthropic' | 'openai' | 'custom';
  apiKey: string;
  baseUrl?: string;
  model?: string;
}

export interface UiActions {
  createSession(): Promise<void>;
  selectSession(id: string): Promise<void>;
  submitTurn(text: string): Promise<boolean>;
  cancelTurn(): Promise<void>;
  setSidebarTab(tab: SidebarTab): void;
  openPluginDoc(id: string): void;
  closeDocs(): void;
  openPluginSettings(id: string): void;
  closePluginSettings(): void;
  /** 返回是否保存成功；workbench 据此保留表单并展示错误。 */
  savePluginSettings(values: Readonly<Record<string, unknown>>): Promise<boolean>;
  changeModel(model: string): Promise<void>;
  openSetup(): void;
  closeSetup(dismiss: boolean): void;
  saveSetup(input: UiSetupInput): Promise<boolean>;
  decide(allowed: boolean, scope?: 'once' | 'session', reason?: string): void;
}

export interface UiHost {
  getState(): UiState;
  readonly actions: UiActions;
}

export interface UiRenderContext {
  openDetails: ReadonlySet<string>;
}

export type UiEntryRenderer = (entry: UiTimelineEntry, ctx: UiRenderContext) => HTMLElement;

export interface UiRendererRegistry {
  register(kind: string, render: UiEntryRenderer, priority?: number): () => void;
  render(entry: UiTimelineEntry, ctx: UiRenderContext): HTMLElement | undefined;
}

export interface UiWorkbench {
  readonly id: string;
  render(state: UiState): void;
  dispose?(): void;
}

export interface UiWorkbenchModule {
  readonly id: string;
  mount(root: HTMLElement, host: UiHost): Promise<UiWorkbench> | UiWorkbench;
}

/** smoke 与测试通过这个只读快照断言界面状态。 */
export interface ClientStatus {
  connected: boolean;
  connecting: boolean;
  hostState: string;
  hostPid: number;
  protocolVersion: number;
  pluginCount: number;
  sessionId: string;
  sessionCount: number;
  sessionIds: string[];
  messageCount: number;
  toolCards: number;
  toolStatuses: string[];
  approvalOpen: boolean;
  approvalTool: string;
  running: boolean;
  assistantText: string;
  diffText: string;
  sidebarTab: SidebarTab;
  pluginDocOpen: boolean;
  pluginDocId: string;
  pluginDocLoaded: boolean;
  model: string;
  modelCount: number;
  configuredProviders: number;
  setupOpen: boolean;
  setupError: string;
  lastError: string;
}

declare global {
  interface Window {
    __onceStatus?: ClientStatus;
  }
}
