# 插件与内核契约速查

来源：`packages/kernel/src` 的公开导出，经 `@once/plugin-sdk` re-export。契约变更规则见 [architecture.md](../architecture.md) §11：**只增不改**，破坏性变更提升 `apiVersion`。

```ts
import {
  definePlugin,
  type Plugin,
  type PluginContext,
  type Tool,
  type Provider,
  type Command,
  type SessionStore,
  type Decision,
  type HarnessEvent,
} from '@once/plugin-sdk';
```

---

## 1. 宿主门面（内核侧）

```ts
function createHarness(options: HarnessOptions): Harness;

interface HarnessOptions {
  harnessVersion: string;
  newId: (prefix: string) => string;
  limits?: Partial<Limits>;
  logger?: Logger;
  now?: () => number;
  defaultProviderId?: string;
  approve?: ApprovalHandler;
  plugins?: readonly string[];       // 初始 session.created 的插件集
}

interface Harness {
  readonly events: EventBus;
  readonly registry: Registry;
  readonly hooks: HookBus;
  readonly operations: PluginOperations; // 在途操作计数与 abort
  readonly limits: Limits;

  subscribe(handler: (event: HarnessEvent) => void): () => void;
  createSession(input: { cwd: string; model: string; id?: string }): Promise<SessionHandle>;
  setSessionModel(sessionId: string, model: string): string; // durable session.model.changed
  replaySession(events: readonly StoredEvent[], fallback: SessionFallback): Promise<SessionHandle>;
  runTurn(sessionId: string, input: UserInput | string): Promise<TurnResult>;
  cancelTurn(turnId: string): boolean;
  activeTurnIds(): string[];       // reload 默认拒绝 / force 中止的依据
  invokeCommand(sessionId: string, name: string, args: string): Promise<{ content?: string; submit?: string }>;

  createPluginContext(opts: {
    id: string;
    dataDir: string;
    config?: Readonly<Record<string, unknown>>;
    logger?: Logger;
  }): PluginContext;
  commitPlugin(owner: string): void;
  revokePlugin(owner: string, opts?: { timeoutMs?: number }): Promise<void>;
  suspendPlugin(owner: string, suspended: boolean): void;
  setPluginIds(ids: readonly string[]): void;
  setApprovalHandler(handler: ApprovalHandler): void;
}

interface SessionHandle {
  readonly id: string;
  view(): SessionView;
  run(input: UserInput | string): Promise<TurnResult>;
  cancel(): boolean;
  lastSeq(): number;
}

type TurnResult = {
  sessionId: string;
  turnId: string;
  reason: 'stop' | 'max_steps' | 'aborted' | 'error';
  usage?: Usage;
  error?: string;
};
```

宿主/测试直接使用；插件作者通常只接触 `PluginContext`。

`PluginOperations`（宿主 drain 用）：

```ts
type PluginOperationKind = 'tool' | 'provider' | 'command' | 'hook';

interface PluginOperation {
  readonly owner: string;
  readonly kind: PluginOperationKind;
  readonly signal: AbortSignal;
  end(): void;                     // 幂等
}

interface PluginOperations {
  begin(owner: string, kind: PluginOperationKind): PluginOperation;
  count(owner: string, kinds?: readonly PluginOperationKind[]): number;
  snapshot(owner: string): { total: number; tool: number; provider: number; command: number; hook: number };
  abort(owner: string, reason?: unknown): number;
  wait(owner: string, opts?: { timeoutMs?: number; kinds?: readonly PluginOperationKind[] }): Promise<boolean>;
  revoke(owner: string): void;
}
```

`wait` 的超时返回 `false`；`timeoutMs <= 0` 表示不设超时。Provider/命令被 abort 时以 `aborted` 结束；工具被 abort 时回灌 `[aborted]` 错误，turn 继续。

---

## 2. 插件与插件上下文

```ts
function definePlugin(plugin: Plugin): Plugin;   // 仅做类型检查

interface Plugin {
  id: string;
  setup(ctx: PluginContext): void | Promise<void>;
  dispose?(): void | Promise<void>;
}

interface PluginContext {
  readonly id: string;
  readonly dataDir: string;
  readonly config: Readonly<Record<string, unknown>>;
  readonly logger: Logger;

  inspect(): RegistrySnapshot;
  resolveProvider(model: string): ResolvedProvider | undefined; // 只读解析（M4-04）

  registerTool(tool: Tool): void;
  registerProvider(provider: Provider): void;
  registerCommand(command: Command): void;
  registerStore(store: SessionStore): void;

  on<K extends HookName>(
    name: K,
    handler: HookHandler<K>,
    opts?: { priority?: number },
  ): () => void;

  subscribe(handler: (event: HarnessEvent) => void): () => void;
  onDispose(fn: () => void | Promise<void>): void;
  emit(type: string, data: unknown, opts?: { durable?: boolean; sessionId?: string }): void;
}

interface RegistrySnapshot {
  tools: ToolSpec[];
  providers: string[];
  commands: string[];
}

interface PluginManifest {          // 宿主在配置装载时校验
  apiVersion: number;               // 必须等于内核 API_VERSION（当前 1）
  main: string;                     // 实际 import 的入口
  platforms?: string[];             // 缺省表示双平台；不匹配标记 skipped
  requires?: { harness?: string };  // 最小 semver 范围
}
```

约束：

- `register*` 只在 `setup` 期间有效；提交后调用抛 `HarnessError('staging_closed')`。
- `on` / `subscribe` 返回取消函数；卸载时自动调用。
- `emit` 类型必须以 `plugin:` 开头，否则抛 `invalid_plugin_event`；`sessionId` 缺省为宿主级事件。
- `inspect()` 是当前快照，随插件启停变化，不要永久缓存。
- `resolveProvider(model)` 返回当前注册表中可用的 `{ provider, modelId, owner }`；用于模型摘要等插件自身能力。它是只读解析，不得用来提交 turn、伪造 usage 或绕过主循环；调用成本由调用方插件自行限额。插件卸载后返回 undefined。
- `onDispose` 反序执行；`dispose` 由宿主调用。

---

## 3. 钩子

```ts
type HookName = keyof HookMap;

interface HookMap {
  'session.start': { session: SessionView };
  'session.end':   { session: SessionView };
  'turn.start':    { session: SessionView; turnId: string; input: UserInput };
  'context.build': { draft: ContextDraft; model: string };
  'tool.before':   { call: ToolCall; tool: ToolSpec };
  'tool.after':    { call: ToolCall; tool: ToolSpec; result: ToolResult };
  'approval.resolved': { call: ToolCall; tool: ToolSpec; approval: ApprovalResponse };
  'turn.end': {
    session: SessionView;
    turnId: string;
    reason: TurnEndReason;
    usage?: Usage;
    error?: string;
  };
}

type HookResult<K extends HookName> = K extends 'tool.before' ? Decision | void : void;

interface HookContext {
  readonly sessionId: string;
  readonly turnId?: string;
  readonly signal?: AbortSignal;
  readonly log: Logger;
}

type Decision =
  | { action: 'allow' }
  | { action: 'ask'; reason: string }
  | { action: 'deny'; reason: string };

interface ApprovalResponse {
  allowed: boolean;
  scope?: 'once' | 'session';
  reason?: string;
}

interface ContextDraft {
  system: PromptSection[];
  messages: Message[];
  tools: ToolSpec[];
  cwd?: string;   // 内核填充；提示词插件可展示工作目录
}
```

| 钩子 | 执行方式 | 异常 |
| --- | --- | --- |
| `session.start` / `session.end` | 观察型，顺序 | 记日志，继续 |
| `turn.start` / `turn.end` | 观察型，顺序 | 记日志，继续 |
| `context.build` | 顺序，原地修改 draft | 记录并跳过该插件 |
| `tool.before` | 顺序，聚合 `deny > ask > allow` | **按 deny 处理** |
| `tool.after` | 观察型，仅已执行的调用 | 记日志，继续 |
| `approval.resolved` | 观察型，审批后 | 记日志，继续 |

- 排序：`priority` 升序，同优先级按注册顺序。
- 没有 `tool.before` 判定 → 内核默认 `ask`。
- 每次调用使用调用开始时的活跃插件快照；暂停/撤销的插件不参与。

---

## 4. 工具

```ts
interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

interface ToolSpec {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: {
    readOnly?: boolean;
    destructive?: boolean;
    risk?: 'low' | 'medium' | 'high';
  };
}

interface Tool extends ToolSpec {
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
  preview?(input: unknown, ctx: ToolContext): Promise<ToolPreview>;
}

interface ToolContext {
  readonly sessionId: string;
  readonly callId: string;
  readonly cwd: string;
  readonly signal: AbortSignal;
  readonly log: Logger;
}

interface ToolResult {
  content: string;      // 回灌给模型
  isError?: boolean;
  data?: unknown;       // 仅供 UI
}

interface ToolPreview {
  title: string;
  detail?: string;
  diff?: string;
}
```

### JSON Schema 子集

```ts
type JsonSchemaType =
  | 'object' | 'string' | 'number' | 'integer'
  | 'boolean' | 'array' | 'null';

interface JsonSchema {
  type?: JsonSchemaType | readonly JsonSchemaType[];
  description?: string;
  properties?: Readonly<Record<string, JsonSchema>>;
  required?: readonly string[];
  enum?: readonly JsonValue[];
  items?: JsonSchema;
  additionalProperties?: boolean;
}
```

不支持的关键字视为内核变更，必须先改 architecture.md。

### 工具结果的错误前缀（实现约定）

`content` 形如 `[code] message`：

| code | 场景 |
| --- | --- |
| `tool_not_allowed` | 不在本轮白名单 |
| `tool_unavailable` | 工具已卸载/暂停 |
| `invalid_json` | 工具参数 JSON 解析失败 |
| `invalid_input` | schema 校验失败 |
| `permission_denied` | 策略或审批拒绝 |
| `aborted` | turn 取消 |
| `tool_timeout` | 工具执行超时 |
| `tool_error` | 工具抛异常 |

---

## 5. 事件

```ts
interface BaseEvent {
  readonly seq: number;        // 会话内单调；宿主级事件独立计数
  readonly at: number;         // epoch ms
  readonly sessionId: string;
  readonly turnId?: string;
  readonly durable: boolean;
  readonly type: string;
}
```

| 事件 | durable | 关键字段 |
| --- | :---: | --- |
| `session.created` | ✅ | `cwd`、`model`、`harnessVersion`、`plugins` |
| `session.model.changed` | ✅ | `model` |
| `turn.started` | ✅ | `turnId`、`input` |
| `message.committed` | ✅ | `message` |
| `tool.requested` | ✅ | `call` |
| `tool.decided` | ✅ | `callId`、`name`、`decision`、`source: 'hook' \| 'default'` |
| `tool.completed` | ✅ | `callId`、`name`、`content`、`isError` |
| `turn.finished` | ✅ | `reason`、`usage?`、`error?` |
| `text.delta` | ❌ | `index`、`delta` |
| `reasoning.delta` | ❌ | `index`、`delta` |
| `tool_call.start` | ❌ | `index`、`id`、`name` |
| `tool_call.delta` | ❌ | `index`、`id`、`json` |
| `plugin:<id>:<name>` | 插件声明 | `data` |
| `plugins.changed` | ❌ | `id`、`state`（含 `draining`/`failed`）、`lastError?`、`tools`/`providers`/`commands` 名列表；`sessionId` 为空串 |

- 折叠：`turn.started` → user 消息；`message.committed` → assistant；`tool.completed` → tool；`turn.finished` → 状态。
- 未知事件类型：存储重放忽略；实时总线只产生已知事件。
- `seq` 用于客户端去重与断线续传（M2）。

---

## 6. Provider

```ts
interface ModelInfo {
  id: string;
  contextWindow: number;
  maxOutputTokens?: number;
  supportsTools: boolean;
  supportsReasoning?: boolean;
}

interface PromptSection {
  id: string;
  text: string;
  cache?: boolean;
}

interface ChatRequest {
  model: string;             // 已去掉 provider 前缀
  system: PromptSection[];
  messages: Message[];
  tools: ToolSpec[];
}

type ProviderEvent =
  | { type: 'text';            index: number; delta: string }
  | { type: 'reasoning';       index: number; delta: string }
  | { type: 'tool_call_start'; index: number; id: string; name: string }
  | { type: 'tool_call_delta'; index: number; id: string; json: string }
  | { type: 'usage';           usage: Usage }
  | { type: 'finish';          reason: 'stop' | 'tool_calls' | 'length' };

interface Provider {
  readonly id: string;
  listModels(): ModelInfo[];
  isConfigured?(): boolean; // 缺省视为已配置
  stream(req: ChatRequest, signal: AbortSignal): AsyncIterable<ProviderEvent>;
}
```

- Provider 不解析工具 JSON、不执行工具、不重试。
- `isConfigured` 供 `models.list` 标记「已装载但缺少凭据」，不得暴露密钥或其长度。
- `index` 是内容块序号；内核按首次出现顺序组装。
- `signal` 必须传到网络层；取消时抛 AbortError。
- 错误直接抛出：turn 标记 `error`，历史保留。

---

## 7. 命令与存储

```ts
interface CommandContext {
  readonly session: SessionView;
  readonly args: string;
  readonly log: Logger;
  readonly signal?: AbortSignal;   // 插件 drain abort 模式触发
}

interface Command {
  name: string;
  description: string;
  run(ctx: CommandContext): Promise<{ content?: string; submit?: string }>;
}

interface SessionSummary {
  id: string;
  cwd: string;
  model: string;
  createdAt: number;
  updatedAt: number;
}

interface SessionStore {
  init(): Promise<void>;
  append(sessionId: string, events: ReadonlyArray<HarnessEvent>): Promise<void>;
  load(sessionId: string): Promise<HarnessEvent[]>;
  list(): Promise<SessionSummary[]>;
}
```

- 命令只由用户触发，模型不能调用。
- 宿主最多一个活跃 SessionStore；存储失败不阻断当前 turn，但恢复时会缺失内容，必须告知用户（M1-09）。

---

## 8. 会话视图与消息

```ts
type ContentBlock =
  | { type: 'text';        text: string }
  | { type: 'reasoning';   text: string }
  | { type: 'tool_call';   id: string; name: string; input: unknown }
  | { type: 'tool_result'; callId: string; content: string; isError?: boolean };

interface Message {
  role: 'user' | 'assistant' | 'tool';
  blocks: ContentBlock[];
}

type SessionStatus = 'idle' | 'running' | 'interrupted';

interface SessionView {
  readonly id: string;
  readonly cwd: string;
  readonly model: string;
  readonly messages: readonly Message[];
  readonly status: SessionStatus;
}
```

系统提示词不进入消息历史；由 `context.build` 每次组装。

---

## 9. 限制与错误

| 限制 | 默认 |
| --- | ---: |
| `maxSteps` | 40 |
| `toolTimeoutMs` | 120000 |
| `approvalTimeoutMs` | 300000 |
| `maxToolOutputChars` | 30000 |
| `maxParallelTools` | 4 |
| `setupTimeoutMs` | 5000 |
| `drainTimeoutMs` | 30000 |
| `disposeTimeoutMs` | 2000 |

```ts
class HarnessError extends Error {
  code:
    | 'session_busy' | 'invalid_model' | 'no_provider' | 'provider_error' | 'aborted'
    | 'tool_not_found' | 'tool_timeout' | 'conflict' | 'staging_closed'
    | 'invalid_plugin_event' | 'plugin_unloaded' | 'unknown_session' | 'unknown_command';
}
```

审批：

```ts
interface ApprovalRequest {
  sessionId: string;
  turnId: string;
  callId: string;
  tool: ToolSpec;
  input: unknown;
  preview?: ToolPreview;
  risk?: 'low' | 'medium' | 'high';
}

type ApprovalHandler = (
  request: ApprovalRequest,
  signal: AbortSignal,
) => Promise<ApprovalResponse>;
```

审批超时/取消/无客户端 → 拒绝；`scope: 'session'` 由策略插件在 `approval.resolved` 中记忆，内核不保存策略状态。

---

## 10. 导出清单

`@once/kernel` 与 `@once/plugin-sdk` 当前导出（节选）：

- 类型与接口：`ContentBlock`、`Message`、`SessionView`、`Usage`、`TurnEndReason`、`HarnessEvent`、`StoredEvent`、`PluginStateName`、`Decision`、`ApprovalResponse`、`ContextDraft`、`HookMap`、`Tool`、`ToolSpec`、`ToolContext`、`ToolResult`、`ToolPreview`、`Provider`、`ProviderEvent`、`ChatRequest`、`ModelInfo`、`Command`、`SessionStore`、`Plugin`、`PluginContext`、`PluginManifest`、`PluginOperations`、`PluginOperation`、`PluginBusySnapshot`、`Limits`、`Logger`。
- 值：`API_VERSION`、`createHarness`、`HookBus`、`EventBus`、`Registry`、`Session`、`dispatchCalls`、`collectAssistant`、`foldSessionEvents`、`validateValue`、`truncateResult`、`resolveLimits`、`DEFAULT_LIMITS`、`silentLogger`、`HarnessError`、`RegistryConflictError`、`definePlugin`、`createTestKernel`、`createEchoProvider`、`runPluginConformanceTests`。
- SDK 测试类型：`TestKernelOptions`、`TestKernel`、`ConformanceOptions`、`ConformanceCaseResult`、`ConformanceReport`。

> `definePlugin`、`createTestKernel`、`runPluginConformanceTests` 只存在于 `@once/plugin-sdk`（M2-07 已实现）。
