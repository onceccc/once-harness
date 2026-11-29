# once-harness 架构设计

| 项目 | 内容 |
| --- | --- |
| 版本 | v1.1（重置基线 + 热插拔修订） |
| 日期 | 2026-11-28 |
| 目标平台 | macOS、Windows |
| 内核语言 | TypeScript（strict、ESM、Node LTS） |
| 状态 | 待评审 |

> 本文档是重置后的架构基线，取代旧版 `docs/knowledge/architecture.md`。旧实现保留在 git 历史中，不构成新架构的兼容义务。
>
> v1.1 修订重点：把「插件可插拔」从启动期扩展到运行期（启停、reload、drain），补齐事件订阅、断线快照、单写者与项目配置信任边界。

---

## 0. 结论先行

1. **内核只做四件事**：跑循环、调工具、发事件、装插件。目标不超过 2500 行，零运行时依赖、零 IO。
2. **其余一切都是插件**：模型、工具、权限、存储、提示词、上下文压缩、MCP。默认发行版只是「一组推荐插件的组合」，不是内核的一部分。
3. **界面只是协议客户端**：CLI、桌面、外部程序共用同一套内核契约和同一套 JSON-RPC 协议；换 UI 不需要改内核。

一句话：**内核提供机制，发行版提供策略，插件提供能力。**

---

## 1. 目标与边界

### 1.1 设计目标

| 目标 | 可验收的标准 |
| --- | --- |
| 内核极小 | `packages/kernel` ≤ 2500 行，零 `node:*` 导入，零第三方依赖 |
| 插件优先 | 任何「换一种实现也合理」的能力都不在内核里 |
| 双平台一致 | 业务代码无平台分支；CI 在 macOS 与 Windows 上跑同一套测试 |
| 可嵌入 | 内核可作为库嵌入 CLI、桌面主进程、外部程序 |
| 可恢复 | 会话状态可由持久化事件重放；进程崩溃不丢已提交内容 |
| 契约稳定 | 插件只依赖 `@once/plugin-sdk`，不接触宿主内部 |

### 1.2 非目标（v1 明确不做）

- 多 Agent 协作编排。
- Linux 支持（保留抽象，但不验证、不承诺）。
- 插件市场、插件签名、插件沙箱。
- 云端会话、多租户、移动端。
- 内置 LSP、内置代码补全模型、内置记忆系统。
- 第三方图形化 UI 插件（第一阶段只支持内置 workbench；第三方 UI 需要先完成隔离与信任模型）。
- 图片、音频等多模态输入（消息模型预留块类型，v1 只实现文本）。

---

## 2. 边界：什么必须进内核

### 2.1 判定原则

一条能力必须通过下面四项检查，且找不到「由插件实现」的可行路径，才允许进内核：

1. **机制而非策略**——它定义「怎么运转」，而不是「运转成什么样」。例如：调用工具是机制，是否允许调用是策略。
2. **契约而非实现**——它是插件之间、内核与客户端之间的公共语言。例如：`Tool` 接口是契约，`read_file` 是实现。
3. **加载悖论**——没有它就无法加载或运行其他插件。例如：插件注册表和循环本身。
4. **第二实现测试**——如果存在第二个同样合理的实现，它就应该可替换，因而必须是插件。权限策略、存储、压缩、提示词都通过此测试。

### 2.2 内核保留清单

| 内核模块 | 职责 | 为什么不能是插件 |
| --- | --- | --- |
| `messages` | 消息与内容块模型 | 所有插件和 Provider 的共同语言 |
| `events` | 事件类型、序号、持久化标记 | 状态、UI、存储的唯一事实来源 |
| `hooks` | 类型化钩子总线 | 插件介入生命周期的唯一入口 |
| `registry` | Tool / Provider / Command 注册表 | 插件贡献能力的落点 |
| `dispatch` | 参数校验、权限聚合、审批、执行、超时、截断 | 模型影响世界的唯一出口，不能下放 |
| `loop` | 一次 turn 的编排 | 内核存在的理由 |
| `session` | 内存状态与事件折叠 / 重放 | 与循环共享状态机 |
| `harness` | 对宿主的门面 API | 宿主的唯一入口 |

### 2.3 必须移出内核的能力

| 能力 | 归宿 | 理由 |
| --- | --- | --- |
| 模型厂商适配 | 插件 | 第二个实现显然存在 |
| 文件 / 搜索 / 命令工具 | 插件 | 领域能力，不是机制 |
| 权限判定与「记住选择」 | 插件（`tool.before` 钩子） | 策略 |
| 会话持久化 | 插件（`SessionStore`） | 存储介质可替换 |
| 系统提示词 | 插件（`context.build` 钩子） | 产品文案，不是机制 |
| 上下文压缩 / 摘要 | 插件（`context.build` 钩子） | 策略，且可多种实现 |
| MCP 客户端 | 插件 | 外部能力接入 |
| 配置解析、日志落盘、密钥读取 | 宿主 | IO，不属于内核 |
| UI 渲染、审批界面 | 客户端 | 内核只发事件与审批请求 |
| token 计数 | Provider / 插件 | 依赖具体模型 |

### 2.4 体量预算

| 包 | 预算 | 依赖限制 |
| --- | ---: | --- |
| `packages/kernel` | ≤ 2600 行 | 零运行时依赖，禁止 `node:*` |
| `packages/plugin-sdk` | ≤ 400 行 | 只 re-export 内核契约与测试工具 |
| `packages/ui-sdk` | ≤ 500 行 | 浏览器侧 UI 类型契约与 `UiRendererRegistry` 接口；禁止 `node:` / `electron` |
| `plugins/ui-default` | ≤ 1400 行 | 客户端 workbench（模板/样式/渲染），不进入宿主进程 |
| `packages/host` | ≤ 2100 行 | 最多 1 个第三方依赖（`ws`） |
| `packages/protocol` | ≤ 1800 行 | 只依赖 `@once/host` 与 `ws`；不得被 host / kernel import |
| `packages/platform` | ≤ 650 行 | 只用 `node:*` |
| 每个默认插件 | 200–800 行 | 按需，但默认插件优先纯 JS |
| `plugins/sidecar`（XL 可选插件） | ≤ 1200 行 | 进程隔离桥接；必须在本文档列明，不得成为默认插件 |
| `apps/cli` | ≤ 900 行 | 只用 `node:*` |
| `apps/desktop/src`（main / supervisor 顶层） | ≤ 1500 行 | 不含子目录 |
| `apps/desktop/src/client`（渲染层） | ≤ 3000 行 | 禁止 `node:` / `electron` / `process.` |

预算不是装饰：它是「极简」唯一可度量的验收标准。超预算的改动必须先修改本文档。宿主超预算时先拆成 `host-core` / `host-plugins` / `host-transport`，不得把逻辑挤回内核。

---

## 3. 总体架构

### 3.1 分层

```text
                 Clients（CLI / Desktop / 外部程序 / SDK）
                                │
                  JSON-RPC over stdio 或 WebSocket
                                │
        ┌───────────────────────▼────────────────────────┐
        │ Protocol（@once/protocol）                       │
        │ JSON-RPC · initialize · 插件管理 · 会话订阅/审批  │
        └───────────────────────┬────────────────────────┘
                                │ 宿主 API
        ┌───────────────────────▼────────────────────────┐
        │ Host（Node）                                    │
        │ 配置 · 插件装载 · 生命周期/drain · 审批桥 · 日志  │
        └──────────┬─────────────────────────┬───────────┘
                   │ 装配 / 注入              │ 读取事件
        ┌──────────▼──────────┐   ┌──────────▼───────────┐
        │ Plugins             │   │ Kernel（纯 TS）       │
        │ providers           │──▶│ loop                 │
        │ tools               │   │ dispatch             │
        │ policy / store      │◀──│ hooks / registry     │
        │ context / mcp       │   │ events / session     │
        └─────────────────────┘   └──────────────────────┘
```

### 3.2 四个概念

| 概念 | 定义 | 是否可替换 |
| --- | --- | --- |
| 内核 Kernel | 循环、调度、契约、事件。不知道文件、网络、模型、UI 的存在 | 否 |
| 宿主 Host | 把内核跑起来：读配置、装插件、接客户端、提供 IO | 可以写第二个宿主 |
| 发行版 Distribution | 一组默认插件 + 默认配置，让 harness 开箱即用 | 可以定制 |
| 客户端 Client | 通过协议观察事件、提交输入、响应审批 | 可以有任意多个 |

边界原则：**内核不可被插件替换；宿主可以被整体替换；具体能力用插件替换。** 把传输、配置加载器、插件加载器本身也做成插件，会陷入「谁先加载加载器」的自举问题，因此它们固定属于宿主。

### 3.3 依赖方向

```text
apps/cli, apps/desktop ──▶ packages/protocol ──▶ packages/host ──▶ packages/kernel
                                                      │                  ▲
                                                      ├──▶ plugins/* ────┘
                                                      └──▶ packages/platform ──▶ plugins/*
```

内嵌模式（当前 CLI）可以直接使用 `@once/host`，但远程/桌面客户端只通过 `@once/protocol`。

规则：

- 内核**从不 import 任何插件**，也不 import 宿主。
- 插件只依赖 `@once/plugin-sdk`（即内核契约）；需要平台能力时依赖 `@once/platform`。
- 宿主负责选择并装载插件；内核只看到注册表里已有的 Tool / Provider。
- 协议只依赖宿主公开 API；**host / kernel 不得 import protocol**，避免传输层反向污染装配层。
- 客户端不接触内核，只接触协议。

---

## 4. 内核设计

### 4.1 消息模型

内核使用与厂商无关的归一化内容块。厂商差异全部由 Provider 插件翻译。

```ts
export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; callId: string; content: string; isError?: boolean };

export interface Message {
  role: 'user' | 'assistant' | 'tool';
  blocks: ContentBlock[];
}

export interface SessionView {
  readonly id: string;
  readonly cwd: string;
  readonly model: string;
  readonly messages: readonly Message[];
  readonly status: 'idle' | 'running' | 'interrupted';
}
```

约定：

- 系统提示词不进入消息历史：它由 `context.build` 生成 `PromptSection[]`，每次请求时组装。这样持久化日志不含易变的产品文案，重放与压缩也不会重复注入。
- 一条 `tool` 消息可携带多个 `tool_result` 块；Anthropic 要求放进 user 消息、OpenAI 使用独立 `tool` 角色，这层翻译由 Provider 完成。
- `input` 在 Provider 流结束后由内核统一解析。Provider 只负责搬运 JSON 字符串，不解析、不执行。
- 工具参数 JSON 非法时，assistant 消息仍保留该调用（`input` 存原始字符串），对应 `tool_result` 标记 `isError`，保证调用与结果成对出现；不进入执行器。

### 4.2 Provider 契约

```ts
export interface ModelInfo {
  id: string;                    // provider 内部的模型 id
  contextWindow: number;
  maxOutputTokens?: number;
  supportsTools: boolean;
  supportsReasoning?: boolean;
}

export interface ChatRequest {
  model: string;
  system: PromptSection[];       // 可带 cache 提示，由 Provider 翻译
  messages: Message[];
  tools: ToolSpec[];
}

export interface PromptSection {
  id: string;
  text: string;
  cache?: boolean;
}

export interface Provider {
  readonly id: string;
  listModels(): ModelInfo[];
  /** 可选：是否已有可用凭据；缺省视为已配置（如 sidecar 自管凭据）。 */
  isConfigured?(): boolean;
  stream(req: ChatRequest, signal: AbortSignal): AsyncIterable<ProviderEvent>;
}

export type ProviderEvent =
  | { type: 'text';            index: number; delta: string }
  | { type: 'reasoning';       index: number; delta: string }
  | { type: 'tool_call_start'; index: number; id: string; name: string }
  | { type: 'tool_call_delta'; index: number; id: string; json: string }
  | { type: 'usage';           usage: Usage }
  | { type: 'finish';          reason: 'stop' | 'tool_calls' | 'length' };
```

- `index` 表示内容块序号，允许文本、推理、多个工具调用交错出现；内核按 `index` 组装，再按首次出现顺序落为 `ContentBlock[]`。
- Provider 不得内部吞掉中断：`signal` 必须一路转发到底层请求。
- Provider 不实现重试。重试属于发行版策略，可后续用钩子或包装 Provider 实现。

### 4.3 Tool 契约

```ts
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolSpec {
  name: string;                  // 全局唯一，冲突时后注册插件装载失败
  description: string;
  inputSchema: JsonSchema;       // 内核支持子集：type（含联合）/properties/required/enum/items/additionalProperties
  annotations?: {
    readOnly?: boolean;          // 只读工具可并行执行
    destructive?: boolean;
    risk?: 'low' | 'medium' | 'high';
  };
}

export interface Tool extends ToolSpec {
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
  preview?(input: unknown, ctx: ToolContext): Promise<ToolPreview>;
}

export interface ToolContext {
  readonly sessionId: string;
  readonly callId: string;
  readonly cwd: string;
  readonly signal: AbortSignal;
  readonly log: Logger;
}

export interface ToolResult {
  content: string;               // 回灌给模型的文本
  isError?: boolean;
  data?: unknown;                // 仅供 UI 展示，不回灌
}

export interface ToolPreview {
  title: string;                 // 例如「修改 src/index.ts」
  detail?: string;               // 变更摘要
  diff?: string;                 // 统一 diff，供审批界面渲染
}
```

`preview` 只在需要用户审批时调用。它失败不阻塞流程，宿主降级为展示工具名与参数。

### 4.4 主循环

```ts
async function runTurn(session: Session, input: UserInput, deps: TurnDeps): Promise<TurnResult> {
  const turnId = deps.ids.next();
  const signal = deps.signals.forTurn(turnId);

  session.beginTurn(turnId, input);
  deps.emit({ type: 'turn.started', turnId, input });
  await deps.hooks.run('turn.start', { session: session.view(), turnId, input });

  try {
    for (let step = 0; step < deps.limits.maxSteps; step++) {
      const draft = session.buildContextDraft();
      await deps.hooks.run('context.build', { draft, model: deps.model });
      const provider = deps.providers.resolve(deps.model);

      const assistant = await collectAssistant(
        provider.stream(toRequest(draft), signal),
        turnId,
        deps.emit,
      );
      session.commitAssistant(turnId, assistant);
      deps.emit({ type: 'message.committed', turnId, message: assistant });

      const calls = assistant.blocks.filter(isToolCall);
      if (calls.length === 0) {
        return session.finishTurn(turnId, 'stop');
      }

      const results = await deps.dispatch.runAll(calls, {
        sessionId: session.id,
        cwd: session.cwd,
        signal,
        turnId,
      });
      session.commitToolResults(turnId, results);
    }
    return session.finishTurn(turnId, 'max_steps');
  } catch (err) {
    if (signal.aborted) return session.finishTurn(turnId, 'aborted');
    return session.finishTurn(turnId, 'error', err);
  } finally {
    await deps.hooks.run('turn.end', { session: session.view(), turnId });
  }
}
```

循环里不出现任何策略判断。压缩在 `context.build` 钩子，权限在 `dispatch`，持久化在宿主订阅事件，提示词在插件。

### 4.5 工具调度

`dispatch.runAll` 的顺序，不可省略：

1. **校验参数**：按工具 schema 子集校验；失败直接产出 `isError` 结果。
2. **聚合权限**：顺序执行所有 `tool.before` 钩子，按 `deny > ask > allow` 聚合；无任何判定时默认 `ask`。
3. **审批**：仅当结果为 `ask` 时，调用内核注入的 `approve(request, signal)`；超时、取消、客户端断开一律视为拒绝。
4. **执行**：只读工具可并行（默认上限 4），含写操作的工具按原始顺序串行；结果始终按原始调用顺序落盘。
5. **超时**：每个工具受 `toolTimeoutMs` 约束，采用「先 abort，再 `Promise.race` 夺回控制权」。工具不响应 signal 时，内核也不会被拖死。
6. **截断**：超过 `maxToolOutputChars` 的内容截断，并在末尾标注截断事实，让模型知道信息不完整。
7. **通知**：执行 `tool.after` 钩子；钩子异常只记日志，不影响结果。

每个 step 以 `context.build` 产出的 `draft.tools` 作为**工具白名单**；`dispatch` 只执行白名单内的工具。模型臆造工具名、或工具在请求后被卸载时，直接产出 `isError` 结果，不查注册表兜底。这样策略插件过滤工具才是真的过滤，而不是只对模型隐藏。

工具抛异常不是内核异常：一律转为 `isError` 的 `tool_result` 回灌，让模型自我纠正。

### 4.6 钩子

钩子是插件介入生命周期的唯一入口。v1 只保留 8 个，不轻易增加。

| 钩子 | 时机 | 可返回值 | 失败策略 |
| --- | --- | --- | --- |
| `session.start` | 会话创建或恢复后 | 无 | 记日志，继续 |
| `session.end` | 会话关闭 | 无 | 记日志，继续 |
| `turn.start` | 用户输入进入循环前 | 无 | 记日志，继续 |
| `context.build` | 每次请求模型前 | 原地修改 `draft` | 记日志，跳过该插件 |
| `tool.before` | 参数校验后、执行前 | `Decision` | **失败即拒绝**（fail-closed） |
| `tool.after` | 工具执行后 | 无 | 记日志，继续 |
| `approval.resolved` | 用户对审批作出选择后 | 无 | 记日志，继续 |
| `turn.end` | turn 结束 | 无 | 记日志，继续 |

```ts
export type Decision =
  | { action: 'allow' }
  | { action: 'ask'; reason: string }
  | { action: 'deny'; reason: string };

export interface ContextDraft {
  system: PromptSection[];
  messages: Message[];
  tools: ToolSpec[];             // 插件可按 turn 过滤可用工具
  cwd?: string;                  // 内核填充，供提示词插件展示工作目录
}
```

规则：

- 同一钩子按 `priority` 升序执行，相同优先级按注册顺序；保证确定性。
- `context.build` 顺序执行，后一个插件看到前一个插件的修改；禁止并行，避免竞态。
- `tool.before` 聚合规则固定为 `deny > ask > allow`，任何插件不能通过返回值放宽另一插件的拒绝。
- 观察型钩子异常不影响主流程；决策型钩子异常必须 fail-closed。
- 每次钩子调用使用「当前活跃插件快照」；正在 draining 的插件不参与，保证卸载不会在决策中途改变聚合结果。

### 4.7 事件的持久化语义

事件分两类：**事实（durable）**与**视图（transient）**。只有事实进入日志。

每个事件都带统一信封，客户端按 `seq` 去重、按 `sessionId` 分流的依据都在这里：

```ts
export interface HarnessEvent {
  readonly seq: number;        // 会话内单调递增
  readonly at: number;         // epoch ms
  readonly sessionId: string;
  readonly turnId?: string;
  readonly durable: boolean;   // 宿主据此决定是否写日志
  // 其余字段由具体事件类型定义
}
```

| 事件 | 持久化 | 说明 |
| --- | --- | --- |
| `session.created` | 是 | 含 `cwd`、使用中的 `model`、`harnessVersion` 与创建时插件集 |
| `session.model.changed` | 是 | 会话切换模型；折叠时更新 `SessionView.model`，重放沿用 |
| `turn.started` | 是 | 含用户输入，折叠时生成 user 消息 |
| `text.delta` / `reasoning.delta` / `tool_call.start` / `tool_call.delta` | 否 | 流式渲染用（`tool_call.start` 携带工具名，便于 UI 先展示卡片） |
| `message.committed` | 是 | 一条完整 assistant 消息 |
| `tool.requested` | 是 | 工具调用请求 |
| `tool.decided` | 是 | 权限判定，审计用 |
| `tool.completed` | 是 | 结果，折叠时生成 tool 消息 |
| `turn.finished` | 是 | 终止原因与用量 |
| `plugin:<id>:<name>` | 插件声明 | 插件自定义事件；压缩进度等视图事件也走这里 |
| `plugins.changed` | 否 | 宿主级事件（`sessionId` 为空串）；携带插件 id、状态、错误与当前工具/Provider/命令名列表 |

折叠规则固定：

- `session.model.changed` → 更新会话使用的模型，不追加消息。
- `turn.started` → 追加 user 消息，会话进入 running。
- `message.committed` → 追加 assistant 消息。
- `tool.completed` → 追加 tool 消息。
- `turn.finished` → 会话回到 idle。
- 未知事件类型 → 忽略，保证旧版本客户端能读新日志。

插件自定义的 durable 事件用于审计与 UI，**内核不会替插件重放状态**。插件需要跨进程重启保留的状态由插件自己写入 `ctx.dataDir`，不要依赖事件日志重建。

### 4.8 不变量

违反任意一条都视为架构退化，PR 不得合并：

1. **内核零 IO**：`packages/kernel` 不出现 `node:fs`、`node:child_process`、`node:http`、`process.env`。CI 用静态扫描强制。
2. **内核不 import 插件**：插件只能由宿主装载。
3. **模型只能通过 Tool 影响世界**：不提供 `eval`、通用脚本逃逸口；新能力必须新增工具。
4. **循环不含策略**：`loop.ts` 不出现权限、压缩、存储、提示词相关的 if-else。
5. **事件是唯一事实来源**：状态变化必须先产生 durable 事件；UI 与存储都消费同一份事件。
6. **平台差异只在 `@once/platform`**：其他包禁止 `process.platform` 判断。
7. **契约只增不改**：事件字段与钩子载荷只允许新增可选字段；破坏性变更必须提升 `apiVersion`。
8. **一切贡献可撤销**：任何注册都必须带 owner；停用插件时原子撤销其全部贡献，不需要重启宿主。
9. **UI 只在客户端**：内核与宿主不感知 DOM、布局、渲染器或窗口；UI 由桌面 UI shell 通过 `UiHost` 契约装载 workbench（§5.9）。

---

## 5. 插件系统

### 5.1 三类贡献

插件通过三种方式接入，不提供第四种：

| 贡献 | 注册方法 | 例子 |
| --- | --- | --- |
| 能力 | `registerTool` / `registerProvider` / `registerCommand` | 文件工具、Anthropic Provider、`/model` 命令 |
| 拦截与观察 | `on(hook, handler)` / `subscribe(handler)` | 权限策略、上下文压缩、审计、遥测 |
| 宿主服务 | `registerStore` | JSONL 会话存储 |

注意：UI 不是内核/宿主插件，而是**客户端侧的插件平面**：桌面启动器的 renderer 入口是协议 shell，布局与渲染由 UI workbench 通过 `UiHost` 契约接管（§5.9）。界面扩展不进入内核或宿主插件运行时，避免 UI 框架反向污染内核。

### 5.2 插件形态

插件是一个 ESM 包，默认导出 `definePlugin` 的结果；包 `package.json` 中带 `harness` 清单。

```json
{
  "name": "@once/plugin-tools-fs",
  "version": "1.2.0",
  "type": "module",
  "harness": {
    "apiVersion": 1,
    "main": "./dist/index.js",
    "platforms": ["darwin", "win32"],
    "requires": {
      "harness": ">=1.0.0 <2.0.0"
    },
    "config": [
      { "key": "mode", "label": "审批模式", "type": "select", "default": "ask", "options": [] }
    ]
  }
}
```

- `config` 是可选的设置字段声明（`string` / `text` / `number` / `boolean` / `select` / `json`）；只影响桌面设置页，不参与宿主装载校验。
- `platforms` 缺省表示双平台都支持；不匹配时宿主直接跳过并说明原因。
- `requires.harness` 是唯一的硬性版本约束；不匹配时拒绝装载。
- **插件之间不建立硬依赖。** 需要探测其他插件是否提供某项能力时，使用 `ctx.inspect()`；缺失时自行降级。装载顺序仅由配置决定。
- 插件之间不得直接 import 对方内部模块；协作只能通过注册表与事件。

```ts
import { definePlugin } from '@once/plugin-sdk';

export default definePlugin({
  id: '@once/plugin-tools-fs',
  setup(ctx) {
    ctx.registerTool({
      name: 'read_file',
      description: '读取一个 UTF-8 文本文件',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
      annotations: { readOnly: true, risk: 'low' },
      async execute({ path }, { cwd, signal }) {
        const abs = resolve(cwd, path);
        return { content: await readFile(abs, { encoding: 'utf8', signal }) };
      },
    });
  },
});
```

### 5.3 PluginContext

```ts
export interface HookContext {
  readonly sessionId: string;
  readonly turnId?: string;
  readonly signal?: AbortSignal;
  readonly log: Logger;
}

export interface Command {
  name: string;                  // 不含斜杠，全局唯一
  description: string;
  run(ctx: CommandContext): Promise<{ content?: string; submit?: string }>;
}

export interface CommandContext {
  readonly session: SessionView;
  readonly args: string;
  readonly log: Logger;
  readonly signal?: AbortSignal;   // 插件 drain 的 abort 模式触发
}

export interface RegistrySnapshot {
  tools: ToolSpec[];
  providers: string[];
  commands: string[];
}

export interface PluginContext {
  readonly id: string;
  readonly dataDir: string;                  // 宿主提供的插件数据目录
  readonly config: Readonly<Record<string, unknown>>;
  readonly logger: Logger;

  inspect(): RegistrySnapshot;               // 当前能力的只读快照
  resolveProvider(model: string): ResolvedProvider | undefined; // 只读解析（如模型摘要）
  registerTool(tool: Tool): void;
  registerProvider(provider: Provider): void;
  registerCommand(command: Command): void;
  registerStore(store: SessionStore): void;  // 宿主级，由 config.store 选中

  on<K extends keyof HookMap>(
    name: K,
    handler: (payload: HookMap[K], ctx: HookContext) => HookResult<K>,
    opts?: { priority?: number },
  ): () => void;

  subscribe(handler: (event: HarnessEvent) => void): () => void;
  onDispose(fn: () => void | Promise<void>): void;
  emit(type: string, data: unknown, opts?: { durable?: boolean; sessionId?: string }): void;
}
```

约束：

- **所有注册都带 owner（插件 id），并且先写入暂存区，`setup` 成功后才原子提交。** setup 失败不会留下半注册状态。
- 插件 id、工具名、Provider id、命令名全局唯一。冲突在提交前检测，冲突插件整体失败，不影响其他插件。
- **能力注册只在 `setup` 期间有效**；运行期新增或删除工具 / Provider / 命令必须通过 `plugin.reload`。MCP 这类动态发现的服务在 setup 内完成发现，或由 reload 刷新，不能边运行边偷偷扩充注册表。
- `inspect()` 返回当前快照，内容会随插件启停变化；插件不得在 setup 时缓存后假设永久有效，应在每次使用前重新查询或接受降级。
- `Command` 只由用户通过客户端触发，模型不能调用；它不是绕过 Tool 权限的通道。
- 同一个宿主最多一个活跃 `SessionStore`。只有配置 `store` 指定的插件可以注册；未指定且恰好一个候选时自动选中，多个候选且未指定时启动报错，而不是「后注册者胜」。非选中插件调用 `registerStore` 直接失败。
- `subscribe` 的回调必须同步、快速、只读；它用于审计、遥测、日志，不得修改会话状态或阻塞循环。异常只记日志。
- `resolveProvider(model)` 返回当前注册表中可用的 Provider（含 modelId 与 owner），供插件实现自身能力（如 `context-budget` 的模型摘要）。它是只读解析：插件不得用它提交 turn、伪造 usage 或绕过主循环；Provider 的调用成本由调用方插件自行限额。

- 钩子与订阅返回的取消函数在插件卸载时自动调用，调用顺序与注册顺序相反；插件也可以用 `onDispose` 注册资源清理。
- `emit` 的类型必须以 `plugin:` 开头，避免与内核事件冲突。可选的 `sessionId` 用于把事件归入某个会话；缺省为宿主级事件，只广播、不写入会话日志。

### 5.4 生命周期与热插拔

插件不是「启动时装一次」，而是宿主生命周期内可启用、停用、重载的资源。没有这一节，「随时可插拔」只是一句口号。

这些机制主要落在宿主：内核只增加 owner 标记与快照式注册表，不增加循环分支。插件生命周期越复杂，越应该留在宿主，而不是渗进 `runTurn`。

#### 状态机

```text
discovered → loading → active → draining → unloaded
                  ↘ failed
```

| 状态 | 含义 | 是否接收新调用 |
| --- | --- | --- |
| `discovered` | 已发现清单，尚未 import | 否 |
| `loading` | 正在 import / setup，贡献暂存 | 否 |
| `active` | 贡献已提交，正常工作 | 是 |
| `draining` | 正在卸载，拒绝新调用，等待在途操作 | 否 |
| `unloaded` | 已 dispose，贡献已撤销 | 否 |
| `failed` | 装载失败，记录 `lastError`，贡献已回滚 | 否 |

#### 原子提交与撤销

- 每个注册（Tool / Provider / Command / Hook / Subscription / Store）都带 owner = 插件 id。
- `setup` 期间写入暂存区；setup 成功后才一次性提交，模型和其他插件看不到半成品。
- 卸载时 `revokeOwner(id)` 原子撤销全部贡献；注册表对外暴露不可变快照，正在遍历的调用不会看到半个注册表。
- 注册冲突在提交前检测；冲突插件整体失败，其他插件不受影响。

#### 卸载（drain）顺序

```text
disable(id):
  1. state = draining；钩子调度器与解析器立即忽略该插件
  2. 拒绝新解析：
     - 新工具调用   → error result「工具已卸载」
     - 新 Provider  → error「模型提供方已卸载」
     - 新命令调用   → error「命令不可用」
  3. 等待在途操作归零：工具执行、Provider 流、命令、钩子
     - wait（默认）：最多 drainTimeoutMs，默认 30s
     - abort：立即触发各操作的 AbortSignal
  4. 调用 dispose()，释放定时器、子进程、文件句柄
  5. revokeOwner(id)，state = unloaded
  6. 通知客户端 plugins.changed
```

在途操作的处理必须确定：

| 在途对象 | `wait` 模式 | `abort` 模式 |
| --- | --- | --- |
| 工具执行 | 跑完并回灌结果 | 触发 signal，回灌中断错误 |
| Provider 流 | 等当前 turn 结束 | 中止流，turn 标记 aborted |
| 钩子调用 | 当前调用跑完 | 不等待；后续调用不再包含该插件 |
| 命令 | 跑完 | 中止并返回错误 |
| `SessionStore` | 特殊：先 flush 再关闭；有活跃会话时默认拒绝卸载 | 同左，需要 `force` |

#### 重载与协作

- `reload = disable + load`；模块 URL 附加 mtime 查询参数，避免 ESM 缓存返回旧代码。
- 默认拒绝在活跃 turn 中 reload；`force: true` 会中止受影响 turn。
- **插件之间没有硬依赖**：不提供拓扑排序、循环检测或级联卸载。任何插件都必须容忍同伴缺失，在 `inspect()` 显示能力不足时降级或返回结构化错误。
- 这牺牲了「加载前就知道缺依赖」的便利，换来任何插件都能被单独拔掉；缺同伴的故障在第一次使用时暴露，而不是阻止宿主启动。
- 插件内存状态在 reload 后丢失，这是可接受代价；需要保留的状态写入 `ctx.dataDir`。

#### 超时

| 阶段 | 超时 | 超时处理 |
| --- | --- | --- |
| `setup` | 5s | 回滚并标记 `failed`；暂存区永久关闭，迟到的注册被忽略并告警 |
| `drain`（wait） | 30s | 转为 abort |
| `dispose` | 2s | 强制撤销，记录疑似资源泄漏 |

三个超时都可以在 `pluginsConfig.<pluginId>` 中按插件覆写；全局默认值只用于兜底。

#### 失败隔离

| 阶段失败 | 处理 |
| --- | --- |
| 清单缺失 / `apiVersion` 不兼容 / 平台不匹配 | 拒绝装载，报告插件名与原因 |
| `import` 抛错 | 记录堆栈，标记 failed，宿主继续启动 |
| `setup` 抛错或超时 | 回滚暂存贡献，标记 failed |
| 运行期工具抛错 | 转为 `tool_result` 错误，不中断 turn |
| 运行期 Provider 抛错 | 结束当前 turn，会话保留 |
| 钩子抛错 | 决策型 fail-closed，观察型记日志继续 |
| `dispose` 抛错 | 记日志，继续撤销贡献与卸载其他插件 |

原则：**单个插件的问题不能阻止宿主启动，不能破坏已提交的会话状态，也不能阻止其他插件被卸载。**

### 5.5 信任模型

v1 的插件**在宿主进程内运行，拥有完整 Node 权限**。

- 这是明确的设计选择，不是疏漏：进程内插件让工具实现、文件操作、流式处理保持简单、低延迟。
- 因此**不要安装不可信插件**。安装插件等同于安装一个本地程序。
- 不可信的外部能力走 MCP：由 `@once/plugin-mcp-bridge` 启动独立子进程，工具调用仍经过权限审批。MCP 子进程不是安全沙箱，只是隔离崩溃与协议边界。
- M4-03 提供可选的进程隔离桥（`@once/plugin-sidecar`）：插件在 sidecar 子进程中运行，只拿到按能力开关裁剪的 `PluginContext` 子集，崩溃与资源占用不拖垮宿主。它仍不是安全沙箱：子进程拥有完整 Node 权限，只继承过滤后的环境变量；不可信代码依旧不应运行。
- 真正的强安全沙箱（seccomp/容器/系统级权限）不在当前承诺范围。

### 5.6 装载与配置

配置来源与优先级（低到高）：

```text
内置默认值 < 用户配置 ~/.once/config.json < 项目配置 .once/config.json < CLI 参数
```

```json
{
  "plugins": [
    "@once/plugin-provider-anthropic",
    "@once/plugin-tools-fs",
    "@once/plugin-tools-shell",
    "@once/plugin-policy-default",
    "@once/plugin-prompt-default",
    "@once/plugin-store-jsonl"
  ],
  "store": "@once/plugin-store-jsonl",
  "model": "anthropic/claude-sonnet-5-5",
  "limits": {
    "maxSteps": 40,
    "toolTimeoutMs": 120000,
    "approvalTimeoutMs": 300000,
    "maxToolOutputChars": 30000,
    "maxParallelTools": 4,
    "setupTimeoutMs": 5000,
    "drainTimeoutMs": 30000,
    "disposeTimeoutMs": 2000
  },
  "pluginsConfig": {
    "@once/plugin-tools-shell": { "shell": "auto" }
  }
}
```

上面是最小集配置。长会话建议再加一行 `"@once/plugin-context-budget"`，它不在内核里，随时可以删除。

- 插件安装到 `~/.once/plugins`（`once plugin add <pkg>@<version>` 内部调用 npm 完成），或作为发行版的直接依赖。安装时写入 lockfile，默认不自动升级。
- 安装依赖本机 npm；宿主以参数数组调用 npm，不经过 shell。桌面发行版若不捆绑 npm，`plugin.install` 返回明确错误，用户可改用 CLI 或只启用内置插件；启用 / 停用 / 重载本身不依赖 npm。
- **信任边界必须写死**：用户级配置可以新增包名与本地路径；项目级 `.once/config.json` 只能启用、停用、配置「用户级已声明」的插件 id。项目配置中出现新包名或路径时忽略并告警，防止 clone 一个仓库就执行代码。
- v1 项目级 `pluginsConfig` 继续整体忽略：插件尚未声明配置 schema，无法判断某个字段是否只是收紧；忽略是安全默认。用户级 `pluginsConfig` 正常生效；运行期 `config.set` 仅对 admin 客户端开放。
- 本地路径插件只允许写在用户级配置，或通过显式 CLI 参数 `--plugin <path>` 传入，且每次启动都需要重新声明。
- 用户级 `cwd` 是会话的默认工作目录（桌面端没有工作目录选择器时依赖它）；显式 CLI/宿主覆盖优先，项目级 `cwd` 始终忽略。
- 机密不写进配置文件：支持 `${env:ANTHROPIC_API_KEY}` 与 `${keychain:ANTHROPIC_API_KEY}` 两种插值，解析在宿主，且不得出现在日志、事件、导出中。`${keychain:NAME}` 读取系统钥匙串（服务名固定 `once-harness`，见 §8）；条目不存在时回退同名环境变量并告警（每次启动每个名字最多一次）；两者都没有时报错，错误信息只出现名字，不出现值。工具参数与工具结果会进入 durable 事件，涉及机密的插件必须自行脱敏，不要把长期密钥作为工具参数传递。
- 钥匙串条目由 `once keychain set|get|delete <NAME>` 管理。写入走 stdin 或隐藏输入，密钥不出现在进程参数与命令行历史中；`config.get` 对疑似凭据字段（`apiKey`、`token`、`secret`、`password`、`credential` 等）返回 `[redacted]`。
- 启停状态以用户配置为声明，项目配置只能收紧（禁用），不能放宽；`plugin.list` 返回 effective 状态与来源，避免 UI 显示「已启用」但实际未生效。
- 网络安装只发生在用户显式执行 `plugin add` 时；启动过程不自动联网。
- 修改插件配置不会自动重启插件：宿主标记 `reloadRequired`，由 `plugin.reload` 显式生效，避免半途改变正在运行的 turn 策略。

### 5.7 默认发行版

发行版 = 默认插件 + 默认配置，目标是「装完就能用」，但不把任何一项写死。

| 插件 | 最小集 | 推荐 | 提供 |
| --- | :---: | :---: | --- |
| `plugin-provider-anthropic` | ✓ | | Anthropic Messages API 适配（至少需要一个 Provider） |
| `plugin-tools-fs` | ✓ | | `read_file` / `write_file` / `edit_file` / `glob` / `grep` |
| `plugin-tools-shell` | ✓ | | `shell`（zsh / pwsh / cmd 自动探测） |
| `plugin-policy-default` | ✓ | | 只读放行、写入询问、命令询问、高危命令拒绝 |
| `plugin-prompt-default` | ✓ | | 基础系统提示词、工作目录与平台信息段 |
| `plugin-store-jsonl` | ✓ | | 事件日志 + 会话恢复；移除后仅内存会话 |
| `plugin-context-budget` | | ✓ | token 预算估算与历史压缩（视图层） |
| `plugin-provider-openai` | | 可选 | OpenAI 兼容协议适配（含本地模型网关） |
| `plugin-mcp-bridge` | | 可选 | 接入 stdio MCP Server |

最小集只保证「能跑」；推荐集补上长会话能力；可选集按需启用。移除任意一项都应能启动，行为退化而不是崩溃：

- 移除 `context-budget`：完整历史回传，超窗由 Provider 报错。
- 移除 `tools-shell`：模型不再看到 `shell` 工具，其他工具不受影响。
- 移除 `store-jsonl`：会话只在内存中，resume 不可用。
- 移除全部 Provider：启动时告警，`turn.submit` 时明确报「没有可用 Provider」，而不是静默失败；这样仍能进入插件管理去补装。

注意：**压缩不是内核行为**。内核不会阻止上下文超窗，只是把当前上下文交给 Provider。

模型解析：`model` 采用 `<providerId>/<modelId>`。Provider 插件注册时声明 `id`，宿主按前缀匹配；无前缀时使用配置中的默认 Provider。

非交互模式：`plugin-policy-default` 支持 `mode: 'ask' | 'allow' | 'deny'`。`once run --yes` 只是把该插件配置切到 `allow`，内核仍然收到 allow 决策并写入 `tool.decided` 事件；内核没有 `--yes` 旁路。

### 5.8 Plugin SDK

`@once/plugin-sdk` 是插件作者唯一需要依赖的包，内容只有：

- 全部内核契约类型的 re-export（`Tool`、`Provider`、`HookMap`、`Decision` 等）。
- `definePlugin` 辅助函数。
- 测试工具 `createTestKernel({ provider, tools, hooks })`，用内存替身驱动一轮完整循环，不碰文件系统与网络。
- 一致性测试 `runPluginConformanceTests(plugin)`：校验清单、setup/卸载、注册冲突、钩子取消、dispose 幂等，以及「卸载后不再收到调用」。第三方插件应先跑通它再发布。

SDK 不暴露宿主内部对象（配置加载器、插件加载器、传输层）。

### 5.9 客户端 UI 插件平面（Phase 1：仅内置 workbench）

UI 是客户端侧的第二种插件平面，不属于 §5.1 的三类内核贡献。内核与宿主不感知 DOM、布局、渲染器或窗口。

```text
Electron main（启动器）
  ├─ app://once：renderer/、dist/client/、plugin-docs、/ui-plugins/<id>/...
  └─ renderer：UI shell（协议连接 / 会话折叠 / 审批路由 / 动作）
       └─ @once/plugin-ui-default（plugins/ui-default）
            └─ 布局 + 渲染 + 渲染器注册表
```

- **契约包**：`@once/ui-sdk`（`packages/ui-sdk`）只包含浏览器侧类型与 `UiRendererRegistry` 接口；默认 workbench 实现注册表。不依赖 Node、Electron、宿主或桌面实现。
- **shell**：只负责 `initialize`、会话订阅、事件折叠、审批与服务端请求路由、Provider 引导动作；通过 `UiHost` 暴露只读 `UiState` 与 `UiActions`。
- **workbench**：`@once/plugin-ui-default`（`plugins/ui-default`）拥有窗口内全部布局、模板与 DOM；消费 `UiState`，调用动作，不直接接触协议、WebSocket token 或 Electron。
- **渲染器注册表**：以 entry kind（`user` / `assistant` / `tool`，后续可扩展）为键；支持优先级、异常回退与注销。Phase 1 只注册内置默认渲染器。
- **数据契约**：`UiState.session` 同时提供保序的 `messages`（原始消息与块顺序）与派生 `timeline`；`timeline` 不能替代原始消息契约，避免自定义渲染丢失块顺序。
- **模板归属**：内置 workbench 自己提供 `plugins/ui-default/assets/template.html` 与 `style.css`（构建复制到 `dist/`）；`renderer/index.html` 只保留 `#root`、CSP 与启动脚本。workbench 模板加载失败时，启动器显示纯文本回退，不影响 shell 连接与审批路由。
- **资产路由**：`app://once/ui-plugins/<id>/...` 从应用内 `node_modules` 提供内置 UI 插件资产；main 只传入内置白名单，路径做包含检查。Phase 1 不扫描 `<dataDir>/plugins`。

Phase 1 规则：

- 只加载桌面白名单中的 `@once/plugin-ui-default`；不加载任何第三方 UI 代码。
- 审批弹窗与 Provider Key 表单由内置 workbench 渲染，但审批路由与密钥写入仍在 shell/main；workbench 只回传用户动作，不持有 endpoint token 或 admin 能力。
- UI 插件 API 使用独立版本（后续 `harness.ui.apiVersion`），不复用 kernel `apiVersion`；Phase 1 不冻结对外 UI 插件 API。

信任模型：同上下文 UI 代码拥有页面全部权限（可读 DOM、取 `window.once`、自声明 admin/approval）。因此第三方 UI 插件必须等隔离方案（独立 origin 或独立文档 + 序列化桥）落地后再开放；Phase 1 明确不支持。

---

## 6. 协议与进程模型

### 6.1 协议

JSON-RPC 2.0，两种传输：

- `stdio`：换行分隔 JSON，用于 SDK、Electron utilityProcess。
- `WebSocket`：文本帧，用于浏览器渲染层与远程调试。

客户端方法：

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `initialize` | `{ protocolVersion, client: { name, capabilities } }` | `{ protocolVersion, server, plugins }` |
| `session.create` | `{ cwd?, model? }` | `{ sessionId }` |
| `session.setModel` | `{ sessionId, model }` | `{ model }` |
| `models.list` | `{}` | `{ providers: [{ provider, configured, models }], defaultModel }` |
| `session.resume` | `{ sessionId }` | `{ sessionId, messages, seq, model }` |
| `session.subscribe` | `{ sessionId }` | `{ snapshot: { messages, status, seq, pendingApproval? }, tools, model }` |
| `session.unsubscribe` | `{ sessionId }` | `{}` |
| `session.list` | `{}` | `{ sessions: SessionSummary[] }` |
| `turn.submit` | `{ sessionId, input }` | `{ turnId }` |
| `turn.cancel` | `{ turnId }` | `{}` |
| `tools.list` | `{ sessionId }` | `{ tools: ToolSpec[] }` |
| `command.invoke` | `{ sessionId, name, args }` | `{ content? }` |
| `config.get` / `config.set` | key / value | `{ requiresReload?: string[] }` |
| `plugin.list` | `{}` | `{ plugins: PluginStatus[] }` |
| `plugin.enable` / `plugin.disable` | `{ id, mode?, timeoutMs? }` | `{ state }` |
| `plugin.reload` | `{ id, force? }` | `{ state }` |
| `plugin.install` | `{ spec }` | `{ id, version }` |
| `plugin.remove` | `{ id }` | `{}` |

`models.list` 是只读、无凭据的目录，不要求 `admin`；`session.setModel` 只允许会话的创建/订阅方在空闲时调用，切换写入 durable 事件。

服务端通知与请求：

- `event`：只推送给订阅了该会话的客户端；信封带 `seq`，客户端按 `seq` 去重，断线后通过重新 `session.subscribe` 获取快照。
- `plugins.changed`：`{ id, state, lastError?, tools, providers, commands }`，插件启用/停用/失败后推送，客户端据此刷新工具与命令列表。
- `approval.request`：服务端发起的 JSON-RPC 请求，发给订阅该会话、且在 `initialize` 中声明 `approval` 能力的客户端；第一个有效响应获胜，其余响应忽略；无合格客户端或超时即拒绝。审批是双向请求，不需要额外的 `approval.resolve` 方法。
- `approval.cancelled`：`{ requestId, reason }`，审批被取消、turn 结束或已有其他客户端响应时推送，客户端据此关闭弹窗。

补充约定：

- `initialize` 必须是第一个调用；`protocolVersion` 不匹配时服务端返回明确错误，客户端不得继续。
- `session.subscribe` 返回的 `snapshot` 是 `seq` 时刻的状态；之后的事件从 `seq + 1` 开始推送。不补发断线期间的 delta，客户端用快照对齐最终消息，再继续接收增量。
- 快照只包含已提交的消息；正在流式生成的内容不会补发，会在下一次 `message.committed` 后一次性可见。
- 快照包含 `pendingApproval`：客户端断线重连后能接上正在等待的审批，而不是让内核一直等到超时；同一请求仍只接受第一个响应。
- 同一会话同时只允许一个活跃 turn；重复 `turn.submit` 返回 `session_busy`，不会静默排队。
- `plugin.install` / `plugin.remove` 只允许修改用户级安装目录，且必须由用户显式触发；项目级配置不能调用它们。这些方法以及 `plugin.enable/disable/reload`、`config.set` 要求客户端在 `initialize` 中声明 `admin` 能力，普通只读客户端无法远程装卸代码。
- 本机 CLI 与桌面客户端默认声明 `admin`；第三方客户端不声明即只能观察与提交对话。
- `config.get` 返回的配置对疑似凭据字段脱敏（`apiKey` / `token` / `secret` / `password` / `credential`，大小写不敏感，递归处理 `pluginsConfig`），避免 `${env:...}` 或 `${keychain:...}` 解析后的密钥经协议外泄；`config.set` 仍可写，但返回值不含原值。
- `plugin.remove` 只删除用户安装目录中的插件；随发行版分发的内置插件只能停用，不能删除，避免把开箱即用的能力拆坏后无法恢复。

### 6.2 审批时序

```text
Kernel            Host                     Client
  │ approve(req)    │                        │
  ├────────────────▶│ approval.request       │
  │                 ├───────────────────────▶│
  │                 │                        │ 用户查看 diff
  │                 │◀───────────────────────┤ 响应同一 id
  │◀────────────────┤ { allowed, scope }     │
  │ 执行 / 拒绝      │                        │
```

- `approval.request` 携带 `tool`、`input`、`preview`、`risk`，客户端只负责展示，不做判定。
- 审批路由到「订阅了该会话且声明 `approval` 能力」的客户端；多个客户端同时在线时第一个响应获胜，其余客户端收到 `approval.cancelled` 通知并关闭弹窗。
- `scope` 取值为 `'once' | 'session'`。`'session'` 时，`approval.resolved` 钩子让策略插件记住该授权；内核不保存任何策略状态。
- 用户拒绝后，模型收到结构化错误（含拒绝原因），循环继续。
- 审批客户端断开时，若还有其他合格客户端，宿主重新发送同一个逻辑审批（新的 JSON-RPC id）；全部断开或 turn 被取消时，挂起的审批按拒绝处理。
- 非交互模式不是内核旁路：`plugin-policy-default` 在 `tool.before` 阶段直接返回 allow/deny，不会产生 `approval.request`；内核仍然记录 `tool.decided`。

### 6.3 进程形态

| 形态 | 组合 | 用途 |
| --- | --- | --- |
| 嵌入式 | 进程内：Host + Kernel + Plugins | 单元测试、SDK、无守护进程时的 CLI |
| 守护式 | `once serve` 独立进程 + 多客户端 | 浏览器调试、多窗口、长期运行 |
| 桌面 | Electron main 通过 `utilityProcess.fork(host)` 拉起宿主，renderer 连 WebSocket | 分发 |

- 桌面不用 Electron IPC 承载业务协议，避免界面与内核耦合；Electron main 只负责窗口、生命周期、宿主重启与清理。
- 桌面宿主运行在 `utilityProcess` 中：进程崩溃不会带走窗口；main 重启它之后，客户端重新 `session.subscribe` 拿快照，会话可从 store 恢复。
- 默认插件必须纯 JS。依赖原生模块的插件要么按 Electron ABI 构建，要么作为独立 sidecar 运行；这是插件作者的责任，内核不为此增加抽象。
- 宿主默认只监听 `127.0.0.1`，端口为 0（随机）。守护模式在 `~/.once/run/host.json`（权限 0600）写入 `{ "url", "token", "pid" }`；CLI 的插件与配置命令发现该文件时直接连上运行中的宿主，否则为本次命令启动嵌入式宿主。
- `once chat` 优先复用运行中的宿主；没有宿主时使用嵌入式模式。这样 CLI 与桌面看到的是同一套插件状态，而不是各装各的。
- **单写者约束**：每个数据目录只允许一个宿主写会话日志；宿主启动时获取 `~/.once/run/store.lock`。第二个写者必须被明确拒绝，不能产生交错的 JSONL。锁文件记录 pid 与进程启动时间，pid 已不存在时自动接管，避免崩溃后永久锁死。
- 宿主异常退出可能遗留工具子进程；默认 shell 工具使用独立进程组并在正常退出时 `killTree`，异常退出的残留清理不纳入 v1 承诺，需要强保证的插件应使用 sidecar 或系统级作业对象。
- WebSocket 握手校验随机 token 与 `Origin`；token 只存在于内存、启动输出与 0600 的 endpoint 文件中（Windows 使用当前用户 ACL）。
- **桌面监管**（M3-01）：Electron main 用 `utilityProcess.fork` 启动一个 CommonJS 引导脚本，再动态 `import` ESM 宿主入口；宿主在子进程内创建 Host 与 WebSocket。main 与宿主之间只有一组内部启动 IPC（不对外、不承载业务协议）：宿主上报 `ready { endpoint, plugins, capabilities, protocolVersion }` 或 `error`，main 下发 `shutdown`；渲染层不接触该通道。
- main 对宿主非预期退出做指数退避重启：默认 500ms 起、8s 封顶；连续失败超过 5 次进入 `failed` 并暴露 `lastError`；稳定运行 30s 后清零失败计数。每次重启生成新的端口与 token。
- 渲染层从 preload 取得 `{ url, token }` 并直连 WebSocket；main 在宿主状态变化时推送新的 endpoint 快照，渲染层重新 `initialize` 并 `session.subscribe` 取快照。会话从 store 恢复，main 不保存业务状态。
- 渲染层通过自定义 `app://once` 协议加载，而不是 `file://`：该协议只服务 `renderer/` 与编译后的客户端资源，给页面稳定 Origin 并允许 ES 模块；不放开通用的文件访问开关。
- 渲染层安全基线：`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`，禁用 webview、导航与新窗口；CSP 为 `default-src 'none'`，只放行本机 WebSocket；preload 只暴露启动快照、宿主状态订阅与受校验的 `configureProvider`，不暴露通用 IPC。
- **UI host（Phase 1）**：`renderer/index.html` 只是空启动器；`client/app.ts` 是 UI shell，负责协议连接、会话折叠、审批路由与动作，不拥有布局。内置 UI 插件 `@once/plugin-ui-default`（`plugins/ui-default`）通过 `@once/ui-sdk` 的 `UiHost` 装载，拥有窗口内布局、模板与渲染；渲染器注册表以 entry kind 为键，支持优先级与异常回退。
- **UI 插件加载边界（Phase 1）**：桌面白名单只包含 `@once/plugin-ui-default`；`app://once/ui-plugins/<id>/...` 从应用内 `node_modules` 提供资产，不扫描用户目录、不加载第三方 UI 代码。第三方 UI 插件需要独立 origin/独立文档与序列化桥，不能直接 import 进主页面（同上下文等于完全信任：可读 DOM、取 endpoint token、自声明 admin/approval）。
- 桌面 Provider 引导：渲染层拒绝直接编辑文件或钥匙串；提交 `{ provider, apiKey, baseUrl?, model? }` 后由 main 校验白名单与字符集，把密钥写入系统钥匙串，只把 `${keychain:NAME}` 占位符合并进 `~/.once/config.json`（0600，临时文件 + rename），再重启宿主。明文密钥不落盘、不进日志；配置失败或缺少钥匙串条目时，界面自动打开引导并显示宿主错误。
- 对话客户端只消费协议快照与 `event` / `plugins.changed` / `approval.*` 消息，按 `seq` 去重；断线后重新 `session.resume`（重建句柄）再 `session.subscribe` 取快照。审批弹窗只展示 `approval.request` 的 `tool`、`input`、`preview`，回包 `scope` 为 `once` 或 `session`。
- 桌面打包由 electron-builder 生成 dmg/NSIS。工作区依赖先 staging 成自包含目录再进入 asar；宿主入口、`dist` 与 `node_modules` 解包到 `app.asar.unpacked`，utilityProcess 的入口与 cwd 指向解包目录，渲染资源从 asar 读取。安装包产物必须能直接启动并通过一次真实对话冒烟。
- 发布产物必须带可验证的开发者签名；macOS 额外完成公证并 staple。没有证书时只产出 unsigned 降级构建，并在构建日志、签名报告与 release notes 中明确标注，不得冒充可信任发布。
- 发布由 `v*` tag 触发：tag 版本注入桌面构建，双平台各自运行 verify、打包与安装冒烟，最后生成 `SHA256SUMS.txt` 与 release notes，并创建 **draft** GitHub Release。发布任务不自动对外发布。
- CLI 只暴露最小命令面，插件管理走同一协议，避免出现两套状态：

```text
once chat [--model <id>]
once run "<task>" [--yes]
once serve [--port <n>]
once attach <url>
once plugin list | add <spec> | remove <id> | enable <id> | disable <id> | reload <id>
once session list | resume <id>
```

`once plugin ...` 优先发给运行中的宿主；没有宿主时启动一次性嵌入式宿主完成操作。

---

## 7. 会话、持久化与恢复

### 7.1 会话状态

内核的 `Session` 只保存两样东西：

- 由 durable 事件折叠出的消息历史；
- 当前 turn 的瞬时状态（运行中、待审批、已取消）。

内核不拥有存储，也不在循环中写磁盘。宿主订阅事件，过滤出 durable 事件后交给 `SessionStore`。

并发规则：

- **同一会话同一时刻只允许一个活跃 turn。** 重复提交返回 `session_busy`，不排队，避免两条消息交叉改写同一段历史。
- 不同会话可以并行；每个会话有独立的 `seq` 与 AbortSignal。
- 插件启停不影响已提交的消息，只影响「下一次解析、下一次钩子、下一轮工具列表」。在途 turn 按 5.4 的 drain 规则处理。
- 会话状态只有 `idle` / `running` / `interrupted` 三种对外状态；「待审批」是 turn 内部状态，不写进会话历史。

### 7.2 存储契约

```ts
export interface SessionStore {
  init(): Promise<void>;
  append(sessionId: string, events: HarnessEvent[]): Promise<void>;
  load(sessionId: string): Promise<HarnessEvent[]>;
  list(): Promise<SessionSummary[]>;
}
```

- 默认实现 `plugin-store-jsonl`：`~/.once/sessions/<sessionId>/events.jsonl`，追加写。进程崩溃通常最多丢最后一行；断电可能丢失最后一段未 fsync 的内容，v1 不承诺掉电零丢失。
- 宿主对写入做批量与串行化，避免并发追加破坏行边界。
- 存储失败只记日志并提示用户，不阻断当前 turn；但会话在恢复时会缺失这段内容，必须明确告知。
- 活跃 store 由 `config.store` 唯一指定；没有匹配项时回退到宿主内置的纯内存 store，此时 `session.resume` 明确不可用。
- store `init` 获取数据目录的单写者锁；`dispose` 前先 flush 再释放锁。第二个宿主写同一目录必须被拒绝，而不是「尽量合并」。
- 有活跃会话时默认拒绝卸载 store；`force` 会 flush 后关闭，已有会话继续在内存中运行，但不再可恢复。这条特例必须在 UI 上明确提示。

### 7.3 恢复与中断修复

`session.resume` 的流程：读取 durable 事件 → `kernel.replay(events)` → 重建消息历史 → 继续接受输入。模型沿用 `session.created` 与最后一次 `session.model.changed`；客户端可以在创建或恢复后显式切换。

重放时必须修复「半截 turn」：

- 若最后的 assistant 消息包含 `tool_call`，但日志中没有对应的 `tool.completed`，为每个缺失调用补一条 `isError` 的 tool 消息，内容为「会话在工具执行前中断」。
- 不自动继续执行缺失的工具调用。模型在下一轮看到错误结果后会自行重新规划。
- 半截 turn 在 UI 上标记为「已中断」，而不是假装完成。
- **崩溃窗口**：工具已经产生副作用、但 `tool.completed` 尚未落盘时，恢复后会被当作未执行。写操作工具应尽量幂等，或在工具内部记录执行日志；v1 不提供恰好一次的副作用语义。

### 7.4 压缩是视图，不是历史

`plugin-context-budget` 在 `context.build` 中把旧消息替换为摘要：

- 只修改本轮请求的 `draft.messages`，**不改写事件日志**。
- 因此历史永远可完整回放；压缩策略可以随时更换、对比、回滚。
- 摘要可按「最近一条 durable 事件的 seq」缓存，避免每轮重复摘要。
- 压缩动作发出 transient 的 `plugin:<id>:compacted` 事件，供 UI 展示「已压缩 N 条历史」；内核不认识「压缩」这个概念。

这是一条刻意选择的路线：宁可每轮多一次视图计算，也不让压缩污染事实来源。

---

## 8. 跨平台

所有差异收敛到 `packages/platform`，业务代码只使用其抽象。

| 关注点 | macOS | Windows | 统一抽象 |
| --- | --- | --- | --- |
| Shell | `zsh -lc` | `pwsh -NoProfile -Command`，回退 `powershell` / `cmd` | `detectShell()` |
| 进程树终止 | 进程组 `kill(-pid)` | `taskkill /PID <pid> /T /F` | `killTree(pid)` |
| 路径 | POSIX | 盘符、反斜杠、大小写不敏感 | `node:path`，禁止字符串拼接 |
| 长路径 | 无限制 | 260 字符默认限制 | 超长时加 `\\?\` 前缀 |
| 换行 | LF | CRLF | 编辑保留原文件 EOL |
| 编码 | UTF-8 | 控制台可能是 GBK/CP936 | 子进程强制 UTF-8，必要时 `chcp 65001` |
| 文件监听 | FSEvents | ReadDirectoryChangesW | `chokidar`（插件可选依赖） |
| 凭据 | Keychain（`security`） | Credential Manager（PowerShell `PasswordVault`） | `@once/platform` 的 `keychainGet/Set/Delete`；宿主 `${keychain:NAME}` 插值，缺失时回退 env 并告警 |
| 打包 | dmg / zip | NSIS | `electron-builder` |
| CI | `macos-latest` | `windows-latest` | 同一套 `verify` 命令矩阵执行 |

硬性规则：

1. `@once/platform` 之外不得出现 `process.platform`。CI 静态扫描。
2. 不得硬编码 `bash`、`/bin/sh`、`cmd.exe`；一律走 `detectShell()`。
3. 终止子进程必须用 `killTree`，普通 `kill` 无法清理孙进程。
4. 编辑文件必须保留原 EOL，否则单行改动会产生整文件 diff。
5. 默认插件不使用原生模块；需要 pty 等原生能力时，作为可选插件并自行承担双平台构建。

---

## 9. 仓库结构

```text
once-harness/
├─ packages/
│  ├─ kernel/                 # 纯内核：消息、事件、钩子、注册表、调度、循环
│  ├─ plugin-sdk/             # 插件作者唯一依赖：契约 + definePlugin + 测试工具
│  ├─ host/                   # Node 宿主：配置、装载、生命周期、审批桥、日志
│  ├─ protocol/               # JSON-RPC 2.0：initialize、插件管理、传输与订阅
│  └─ platform/               # shell / killTree / 路径 / EOL / 编码
├─ plugins/
│  ├─ provider-anthropic/
│  ├─ provider-openai/
│  ├─ tools-fs/
│  ├─ tools-shell/
│  ├─ policy-default/
│  ├─ prompt-default/
│  ├─ context-budget/
│  ├─ store-jsonl/
│  └─ mcp-bridge/
├─ apps/
│  ├─ cli/                    # 内嵌宿主，无头入口
│  └─ desktop/                # Electron 薄壳 + 协议客户端
├─ docs/
│  └─ architecture.md
├─ scripts/                   # 静态检查、打包校验
└─ package.json               # npm workspaces
```

工程约束：

- 使用 npm workspaces，不引入额外包管理器；根目录 `npm install` 即可。
- 内核测试用 `node:test` + 内存替身，不 mock 文件系统。
- 默认插件尽量零原生依赖；桌面打包只负责 Electron 外壳，插件运行在宿主进程（Electron utilityProcess 或独立 Node），不进入 renderer。
- 旧版 `docs/knowledge/` 不再维护；知识与决策统一收敛到本文档与 ADR 增补。

---

## 10. 失败模型

| 失败 | 处理 | 是否中断 turn |
| --- | --- | --- |
| 工具参数不合 schema | 结构化错误回灌 | 否 |
| 权限拒绝 | 结构化错误回灌，附原因 | 否 |
| 审批超时 / 全部审批客户端断开 | 视为拒绝；仍有合格客户端时先重新路由 | 否 |
| 工具抛异常 | 结构化错误回灌 | 否 |
| 工具超时 | abort + 竞速夺回控制权，产出错误结果 | 否 |
| 工具不响应 abort | 内核不再等待；后台进程由工具实现方负责清理 | 否 |
| 工具参数 JSON 非法 | 不执行，直接产出错误结果 | 否 |
| Provider 流异常 | `turn.finished` 标记 error，会话历史保留 | 是 |
| Provider 中断 | `turn.finished` 标记 aborted | 是 |
| 达到步数上限 | `turn.finished` 标记 max_steps | 是 |
| 存储写入失败 | 记日志并告警，当前 turn 继续 | 否 |
| 插件装载失败 / setup 超时 | 禁用该插件，宿主继续 | 否 |
| 插件卸载时有在途调用 | 按 5.4 的 wait/abort 策略结束 | 否 |
| 观察型钩子异常 | 记日志，继续 | 否 |
| 决策型钩子异常 | 拒绝该次工具调用 | 否 |
| 宿主异常退出 | 重启后从日志恢复会话；进行中的 turn 标记中断；工具子进程可能残留 | 是（进行中的 turn） |
| 数据目录已有写者 | 拒绝第二个写者，提示 attach 或关闭旧宿主 | 否 |

核心原则：**模型能自我修正的问题，就不要中断整轮。** 中断意味着用户重新发起任务，成本远高于多一次模型往返。

---

## 11. 版本与兼容

| 对象 | 规则 |
| --- | --- |
| 内核 API | 整数 `apiVersion`，不兼容变更必须 +1；插件声明支持的版本 |
| 事件 | 只允许新增类型与可选字段；消费者必须忽略未知类型 |
| 钩子 | 只允许新增钩子与可选载荷字段；禁止改变既有语义 |
| 工具 schema | 内核校验器只支持声明过的子集；新增关键字视为内核变更 |
| 插件 | 各自 semver；发行版锁定推荐版本，不强制升级 |
| 协议 | `PROTOCOL_VERSION=1`；`initialize` 版本不匹配明确报错、不做兼容；JSON-RPC 方法只增不删，废弃方法保留至少一个大版本 |

`apiVersion` 不匹配时，宿主拒绝装载插件并给出明确错误，而不是尝试兼容。

---

## 12. 里程碑

| 阶段 | 交付 | 验收 |
| --- | --- | --- |
| M0 | 内核 + 宿主 + CLI + Mock Provider + 内存发行版 | `once chat` 可完成「模型说 → 调工具 → 回灌 → 结束」；macOS 与 Windows CI 通过；内核零 IO 静态检查通过 |
| M1 | Anthropic / OpenAI Provider、文件工具、命令工具、默认策略、审批、JSONL 存储与恢复、上下文预算插件 | 双平台完成「读取 → 修改 → 运行测试」闭环；拒绝后模型继续；杀进程后可恢复会话；长会话触发压缩视图且事件日志不变 |
| M2 | 插件管理 RPC/CLI、热启停与 reload、drain、MCP Bridge、SDK 一致性测试 | 运行中禁用 `tools-shell` 后下一轮工具列表立即变化；reload Provider 后下一轮生效；缺少协作插件时依赖方降级而不是崩溃；MCP 与内置工具走同一审批路径 |
| M3 | 桌面客户端（Electron 薄壳）、双端打包、签名 | dmg 与 NSIS 安装即可用；界面完全通过协议驱动，不含业务逻辑 |
| M4（可选） | 上下文压缩调优、钥匙串、自动更新、插件沙箱 | 长会话不超窗；凭据不落盘；第三方插件可隔离运行 |

顺序约束：M0 必须在双平台各验证一次再进入 M1。`detectShell` 与 `killTree` 的错误若留到后面，会演变成分散补丁。

任务级拆分、依赖关系与阶段门见 [roadmap.md](roadmap.md)。

---

## 13. 关键决策与取舍

| 编号 | 决策 | 备选 | 理由 | 重审条件 |
| --- | --- | --- | --- | --- |
| D-1 | TypeScript + Node LTS | Rust / Go 内核 | 插件生态、单一语言、内核可被 Electron 直接复用 | 启动速度或单文件体积成为硬指标时，用 Node SEA 或重写宿主，内核契约不变 |
| D-2 | 内核为库，宿主独立 | 单体应用 | 可无头测试、可多客户端、UI 可替换 | 无 |
| D-3 | 插件进程内运行（可信） | 全量沙箱 | 极简、低延迟、实现简单 | 需要运行不可信插件时，增加独立进程宿主，内核契约不变 |
| D-4 | 单一钩子总线 | 多个专用扩展接口 | 扩展点少，内核 API 面小 | 某类钩子出现高频专用逻辑时再细分 |
| D-5 | 压缩是视图，不改日志 | 压缩时改写事件 | 保持事件溯源纯粹，可回放、可对比策略 | 重算摘要成本成为瓶颈时，引入摘要缓存事件 |
| D-6 | JSON-RPC + stdio/WS | Electron IPC / 自定义 HTTP | 一套协议覆盖 CLI、桌面、浏览器、SDK | 流式性能不足时再评估二进制协议 |
| D-7 | npm workspaces | pnpm / bun | 零额外工具，跨平台摩擦最小 | 依赖隔离成为问题时切换 |
| D-8 | Electron 薄壳，桌面不是内核 | Tauri / 自绘 UI | 内核本身是 Node，Electron 直接复用；桌面可替换 | 安装包体积成为主要问题时评估 Tauri + Node 边车 |
| D-9 | CLI 优先，桌面后置 | 先做桌面 | 内核与协议可在终端最快验证，避免被 UI 问题掩盖 | 无 |
| D-10 | 插件集是宿主级，支持运行时启停与 drain | 每个会话一套插件 | 避免会话级状态爆炸；启停后下一轮生效，语义可解释 | 出现多租户或强隔离需求时再引入会话级插件集 |
| D-11 | 项目配置不能引入新代码 | 项目级 `trust` 开关 | clone 仓库不应等于执行代码；项目只能调整已安装插件 | 用户明确要求项目自带插件且接受风险时，再增加显式信任 |
| D-12 | 插件之间不建立硬依赖，只提供能力快照 | 声明式 depends + 拓扑序 | 任何插件都能被单独拔掉；依赖解析会阻止宿主启动，违背可插拔 | 出现必须成对安装的插件时，再加可选 `requires`，默认不强制 |
| D-13 | 重连用快照对齐，不补发 delta | 事件环形缓冲 / 全量重放 | 宿主不需要为每个客户端保留流；最终状态一致即可 | 需要精确回放审计时，再加可选事件缓冲 |
| D-14 | 钥匙串是宿主插值开关（`${keychain:NAME}`），不是内核插件 | 内核 `PluginContext` 增加密钥服务，Provider 显式查询 | 密钥解析本来就在宿主（§5.6）；插值对所有插件配置通用（含第三方 Provider、MCP env），不必逐个改 Provider；内核与 M2 冻结的插件 API 不动。代价是密钥在启动时解析一次，轮换需重启或重载配置 | 需要运行期轮换、按请求动态取密钥时，再评估宿主服务或内核可选接口 |
| D-15 | 模型摘要由 `context-budget` 插件用 `resolveProvider` 直接调用当前 Provider | 宿主注入 summarizer；新增摘要钩子 | `context.build` 本身就是 async 钩子，无需新扩展点；插件可按会话记录调用次数与输入字符上限。摘要请求不进事件日志，也不影响主循环的 usage 记账 | 需要精确计费/配额或摘要模型独立配置时，再评估宿主级预算服务与独立摘要 Provider |
| D-16 | 进程隔离做成可选插件桥（sidecar），内核契约不变 | 内核内置进程传输；独立 sidecar 宿主进程 | 内核只看到普通 `Plugin` 代理，工具/Provider/命令/钩子/事件都走现有接口；能力 API 限制注册面，环境变量过滤；崩溃只让该插件的调用失败 | 需要更强隔离或跨机器时，升级为独立 sidecar 宿主与系统级沙箱 |
| D-17 | v1 不采购代码签名证书，按 unsigned 降级发布；自动更新暂缓 | 采购 Apple Developer Program + Windows CA 证书；自签证书 | 证书是持续成本与外部流程（Apple 公证无免费路径，Windows 证书需硬件令牌/云 HSM）；unsigned 发布明确标注并由用户手动放行。macOS 自动更新要求签名，因此 M4-02 一并暂缓 | 采购证书、企业分发或后续版本重新评估时，按 `knowledge/signing.md` 与 roadmap M3-04 / M4-02 恢复 |
| D-18 | UI 作为客户端侧插件平面：`@once/ui-sdk` + `@once/plugin-ui-default`（Phase 1） | 把 UI 写死在 `app.ts`；让 UI 成为内核/宿主插件 | 保持内核与宿主零 UI；shell 只管协议与动作，workbench 拥有布局/渲染；内置 UI 插件走 `app://once/ui-plugins` 资产路由，先只加载内置白名单，避免同上下文第三方代码获得 token、admin 与审批权 | 完成独立 origin/独立文档与序列化桥后，再开放第三方 UI 插件（`harness.ui.apiVersion`） |

---

## 14. 可插拔性验收

以下场景必须自动化验证，否则不能声称「随时可插拔」：

1. **热禁用**：运行中执行 `once plugin disable tools-shell`，当前会话下一轮的工具列表不再包含 `shell`；在途调用按 wait/abort 策略结束，不会悬挂。
2. **热启用**：新插件注册的工具立即出现在 `tools.list` 与下一次请求的 schema 中；无需重启宿主。
3. **热重载**：修改 Provider 插件配置后 `plugin.reload`，下一轮使用新配置；活跃 turn 中默认拒绝，`force` 时明确标记被中止的 turn。
4. **策略替换**：禁用 `policy-default` 后，工具调用回落到内核默认 `ask`；装入新策略插件后按新规则判定，历史事件不被改写。
5. **压缩插拔**：启用 `context-budget` 后长会话触发压缩视图；禁用后完整历史回传；两种情况下事件日志完全一致。
6. **崩溃隔离**：`setup` 抛错或挂起超过 5s，宿主仍正常启动；`plugin.list` 能看到 `failed` 与 `lastError`。
7. **无硬依赖**：卸载被其他插件使用的工具或 Provider 后，依赖方通过 `inspect()` 发现缺失并降级或返回结构化错误；宿主与其他会话不受影响。
8. **存储切换**：无活跃会话时切换 store；有活跃会话时拒绝并说明原因；`force` 关闭后明确提示「不再可恢复」。
9. **中断恢复**：启停插件后已有会话仍可 `resume`，消息历史一致，半截 turn 被修复为错误结果。
10. **单写者**：第二个宿主写同一数据目录被拒绝，日志中不出现交错行。
11. **UI workbench 可替换（Phase 1 内置）**：内置 workbench 通过 `UiHost` 装载；模板缺失或渲染抛错时显示启动器回退，shell 仍连接宿主，审批在没有 workbench 时按拒绝兜底；渲染器注册表按 entry kind 回退到通用渲染。

前 10 条也是 M2 的验收门槛；第 11 条是 Phase 1 UI 平面的验收门槛。任何一条做不到，说明插件系统还停留在「启动时可配置」，而不是「运行时真可插拔」。

---

## 15. 实现者的第一周

如果只做一件事：把 M0 跑通。

1. 建 `packages/kernel`：消息、事件、钩子、注册表、调度、循环、重放。
2. 建 `packages/host`：配置读取、内嵌模式、审批桥（CLI 终端实现）。
3. 写一个 Mock Provider：按脚本依次返回「文本 → 工具调用 → 最终文本」。
4. 写一个 `echo` 工具与一个 `policy-default` 内存版。
5. 用 `node:test` 覆盖：正常结束、工具报错、权限拒绝、用户取消、步数上限、日志重放。
6. 加一个「注册 → 卸载 → 不再收到调用」的热插拔用例，不要等功能多了再补。
7. 加 CI：macOS + Windows 跑同一命令，并静态断言内核没有 `node:*` 导入。

M0 完成后，后面每一个功能都应该先问：**它能不能作为一个插件存在？** 如果不能，再改内核，并同步修改本文档。
