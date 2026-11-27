# once-harness 需求文档

| 项目 | 内容 |
|---|---|
| 项目代号 | once-harness |
| 文档版本 | v0.3（草案） |
| 更新日期 | 2026-11-27 |
| 文档状态 | 待评审（R-4 / R-5 / R-6 已决策） |

---

## 1. 项目概述

### 1.1 定位

once-harness 是一个**跨平台桌面 AI Agent 执行框架**，以集成开发环境（IDE）为交互载体，驱动大语言模型完成多轮工具调用与代码任务。目标平台为 macOS 与 Windows。

一句话概括职责：**把「模型的无状态补全」转化为「有状态、可中断、可审计、可扩展的任务执行」**。

### 1.2 目标用户

- 需要在本地代码库中委派多步骤任务的开发者。
- 需要在自有产品中嵌入 Agent 能力的团队（通过 SDK 复用内核）。

### 1.3 核心理念

| 原则 | 含义 | 反面做法 |
|---|---|---|
| 内核零 IO | 循环、状态、事件、上下文预算不依赖文件系统与网络，可纯单元测试 | 循环内直接 `fs.readFile` |
| 事件溯源 | 状态 = 事件日志折叠；UI、日志、续跑消费同一份事件 | UI 直接修改内存状态，无法回放 |
| 能力单一出口 | 模型只能通过 Tool 影响世界，权限与审计收口于 Tool 边界 | 给模型一个万能 `eval` |
| 上下文是稀缺资源 | 显式 token 预算与压缩策略，而非无限堆叠历史 | 每轮全量塞历史直至报错 |

---

## 2. 范围界定

### 2.1 本期范围（In Scope）

- 单 Agent 多轮工具调用循环。
- 内置工具集：读取、写入、编辑、搜索、命令执行。
- 工具调用的权限审批与风险分级。
- 会话持久化、检查点与中断恢复。
- 上下文预算管理与自动压缩。
- 桌面 IDE 界面：编辑器、文件树、对话面板、Diff 审批视图。
- 扩展机制：生命周期钩子、外部工具接入（MCP）。
- macOS 与 Windows 双端打包分发。
- 为多 Agent 协作编排预留扩展点（本期不实现）。

### 2.2 非目标（Out of Scope）

- 多 Agent 协作编排（本期仅单 Agent 为主线）。
- 云端托管服务与多租户。
- 自研代码补全模型（复用外部 LLM Provider）。
- 移动端与浏览器端。
- 团队协作编辑（多人实时协同）。

---

## 3. 功能需求

### FR-1 Agent 核心循环

| 编号 | 需求描述 | 优先级 |
|---|---|---|
| FR-1.1 | 支持「用户输入 → 模型响应 → 工具执行 → 结果回灌」的循环，直至模型结束或达到步数上限 | P0 |
| FR-1.2 | 循环全链路支持流式输出，包括文本增量、推理增量、工具调用参数增量 | P0 |
| FR-1.3 | 支持用户随时中断当前轮次，中断需贯穿模型请求与工具执行 | P0 |
| FR-1.4 | 单轮最大步数可配置，超限时向模型与用户报告 | P1 |
| FR-1.5 | 循环逻辑不包含任何策略，压缩、权限、持久化均为可替换的外部组件 | P0 |

### FR-2 工具系统

| 编号 | 需求描述 | 优先级 |
|---|---|---|
| FR-2.1 | 工具以 `name + description + inputSchema` 声明，schema 用于模型侧与执行前校验 | P0 |
| FR-2.2 | 内置工具至少覆盖：文件读取、文件写入、精确编辑、目录遍历、内容搜索、命令执行 | P0 |
| FR-2.3 | 工具声明并发语义：只读工具可并行，写操作串行 | P0 |
| FR-2.4 | 工具执行支持超时控制，超时后可被强制终止 | P0 |
| FR-2.5 | 工具输出超长时按策略截断，并向模型标注截断事实 | P1 |
| FR-2.6 | 工具执行失败以结构化错误返回给模型，使模型可自我纠正 | P0 |

### FR-3 权限与审批

| 编号 | 需求描述 | 优先级 |
|---|---|---|
| FR-3.1 | 每次工具调用须经权限判定，结果为允许 / 询问 / 拒绝 | P0 |
| FR-3.2 | 工具声明风险等级，默认等级为「询问」 | P0 |
| FR-3.3 | 「询问」在 IDE 中以可视化 Diff 或明确描述呈现，供用户确认 | P0 |
| FR-3.4 | 用户拒绝后，模型收到结构化拒绝原因并继续循环，而非直接终止会话 | P0 |
| FR-3.5 | 支持会话级「允许此类操作」的批量授权，减少重复打扰 | P1 |
| FR-3.6 | 所有权限判定结果写入事件日志，可审计 | P0 |

### FR-4 上下文管理

| 编号 | 需求描述 | 优先级 |
|---|---|---|
| FR-4.1 | 显式维护 token 预算，按模型上下文窗口计算可用空间 | P0 |
| FR-4.2 | 达到预算阈值（建议 70%）时触发历史压缩，而非等到超限 | P1 |
| FR-4.3 | 压缩以摘要替换旧消息，压缩动作作为独立事件落盘，保证可回放 | P1 |
| FR-4.4 | 编辑器上下文（当前文件、选区、诊断信息）作为独立 prompt 段注入，不污染消息历史 | P1 |
| FR-4.5 | 上下文构造须为确定性函数：相同输入产生相同 prompt | P1 |

### FR-5 会话与恢复

| 编号 | 需求描述 | 优先级 |
|---|---|---|
| FR-5.1 | 会话状态由不可变事件日志驱动，事件追加写 | P0 |
| FR-5.2 | 每轮结束后写入检查点快照 | P1 |
| FR-5.3 | 进程异常退出后，可基于事件日志与检查点恢复会话 | P1 |
| FR-5.4 | 会话可导出为可读格式用于问题排查 | P2 |

### FR-6 IDE 界面

| 编号 | 需求描述 | 优先级 |
|---|---|---|
| FR-6.1 | 提供代码编辑器、文件树、Agent 对话面板三大主区域 | P0 |
| FR-6.2 | 对话面板实时渲染流式文本与工具调用过程 | P0 |
| FR-6.3 | 工具修改文件前，提供 Diff 对比视图供确认 | P0 |
| FR-6.4 | 将语言服务（LSP）诊断信息注入 Agent 上下文，使模型感知编译错误 | P1 |
| FR-6.5 | 支持在编辑器中选中代码片段作为对话附件 | P1 |
| FR-6.6 | 界面须在 macOS 与 Windows 上保持一致的交互与视觉体验 | P0 |

### FR-7 扩展机制

| 编号 | 需求描述 | 优先级 |
|---|---|---|
| FR-7.1 | 提供生命周期钩子：提交前、工具调用前、工具调用后、轮次结束 | P1 |
| FR-7.2 | 外部工具通过 MCP 接入，在注册表中与内置工具同构，仅多来源标识 | P1 |
| FR-7.3 | 扩展不得要求修改内核代码 | P1 |

### FR-8 分发

| 编号 | 需求描述 | 优先级 |
|---|---|---|
| FR-8.1 | macOS 输出 dmg，覆盖 arm64 与 x64 | P1 |
| FR-8.2 | Windows 输出安装包，覆盖 x64 与 arm64 | P1 |
| FR-8.3 | 完成 macOS 公证与 Windows 代码签名，避免用户被系统拦截 | P1 |
| FR-8.4 | 支持应用内自动更新 | P2 |

---

## 4. 非功能需求

### NFR-1 跨平台

| 编号 | 需求描述 |
|---|---|
| NFR-1.1 | 同时支持 macOS 与 Windows，功能对等 |
| NFR-1.2 | 平台差异须收敛到独立的 `platform` 包，业务代码不得出现平台分支判断 |
| NFR-1.3 | 核心测试须在双平台 CI 中执行 |

### NFR-2 性能

| 编号 | 需求描述 |
|---|---|
| NFR-2.1 | 首字节响应仅受模型侧延迟影响，本地不引入额外缓冲 |
| NFR-2.2 | Agent 长任务不得阻塞界面交互 |
| NFR-2.3 | 大文件读写与搜索须有上限保护，避免内存溢出 |

### NFR-3 安全

| 编号 | 需求描述 |
|---|---|
| NFR-3.1 | 渲染进程禁用 Node 集成，启用上下文隔离 |
| NFR-3.2 | 渲染进程仅能通过最小化预加载接口访问主进程能力 |
| NFR-3.3 | Agent 运行于独立进程，与主进程和渲染进程隔离 |
| NFR-3.4 | 凭据优先存储于系统钥匙串；环境变量仅作兼容回退，且回退须显式告警 |
| NFR-3.5 | 凭据无论来源，均不得写入日志、事件或导出文件 |
| NFR-3.5 | 命令执行须可整组终止，避免残留子进程 |

### NFR-4 可测试性

| 编号 | 需求描述 |
|---|---|
| NFR-4.1 | 内核可在无网络、无文件系统条件下测试 |
| NFR-4.2 | 提供 Mock Provider 以驱动完整循环，无需真实凭据 |

### NFR-5 可维护性

| 编号 | 需求描述 |
|---|---|
| NFR-5.1 | 依赖方向严格向下，禁止反向依赖 |
| NFR-5.2 | 所有跨进程通信复用统一事件协议，不得新增并行协议 |

---

## 5. 架构设计

### 5.1 分层

```
┌──────────────────────────────────────────────────────┐
│  Interface    CLI/TUI  ·  Desktop IDE  ·  SDK 嵌入   │
├──────────────────────────────────────────────────────┤
│  Extension    Tools · Hooks · Skills · MCP 客户端     │
├──────────────────────────────────────────────────────┤
│  Orchestration  多 Agent 编排（本期预留，不实现）     │
├──────────────────────────────────────────────────────┤
│  Runtime      Executor · Policy · Sandbox · Store     │
├──────────────────────────────────────────────────────┤
│  Platform     Shell 探测 · 进程树终止 · EOL · 编码    │
├──────────────────────────────────────────────────────┤
│  Kernel       Loop · Session · Context · Events       │
└──────────────────────────────────────────────────────┘
        Provider 适配层（Anthropic / OpenAI / 本地）横向依赖注入
```

依赖方向严格向下。Kernel 只依赖接口，不依赖实现。

### 5.2 核心抽象

| 抽象 | 职责 | 关键约束 |
|---|---|---|
| Provider | 将统一请求转为各家 API 调用，输出归一化流事件 | 仅以异步迭代器暴露，禁止内部重试吞掉中断 |
| Tool | 一项原子能力 + schema + 风险等级 + 并发语义 | 执行须幂等，或显式声明非幂等 |
| ToolExecutor | 参数校验、分级并发、超时、结果截断 | 只读并行，写操作串行 |
| Policy | 对每次工具调用做允许 / 询问 / 拒绝判定 | 唯一权限收口点 |
| ContextManager | 构造模型 prompt，管理预算与压缩 | 纯函数式，确定性输出 |
| Session | 消息历史 + 元数据 + 检查点 | 只能由事件驱动变更 |
| Event | 系统内唯一事实来源 | 追加写，不可变 |

**多 Agent 编排的预留方式**（对应 R-4，本期不实现）：

1. `Session` 携带 `agentId` 字段，本期恒为默认单值。
2. `Event` 为可扩展的判别联合类型，编排类事件以新增 `type` 追加，不修改既有定义，因此现有消费者无需改动。
3. `Store` 以 `agentId` 为分区键，多会话天然可并行持久化。

由此，未来实现编排只需新增 Orchestration 层并通过派生多个 `Session` 组合，Kernel 无需修改。

### 5.3 进程模型

```
┌──────────────────────────────────────────────────────────────┐
│ Main Process (Node)                                          │
│  窗口 / 菜单 / 生命周期 · 自动更新 · Agent Host 监管与重启     │
└──────────┬────────────────────────────────┬──────────────────┘
           │ IPC (invoke / handle)          │ utilityProcess.fork
           ▼                                ▼
┌──────────────────────────┐    ┌──────────────────────────────┐
│ Renderer (Chromium)      │    │ Agent Host (独立进程)         │
│  React + Monaco          │◄───┤  core loop · provider        │
│  文件树 / Chat / Diff    │    │  executor · policy · store    │
│  contextIsolation: true  │    └──────────┬───────────────────┘
└──────────────────────────┘               │ spawn / pty
                                           ▼
                              ┌──────────────────────────────┐
                              │ Tool Sandbox (pty 子进程)     │
                              │  zsh | pwsh · 独立进程组      │
                              └──────────────────────────────┘
```

**关键决策：Agent 运行于 `utilityProcess`。**

- 不放渲染进程：渲染进程必须开启上下文隔离，不得持有 Node 权限。
- 不放主进程：Agent 为长任务且可能崩溃，置于主进程会连带卡死界面；独立进程崩溃后可由主进程重启，并从检查点恢复。
- 工具沙箱使用伪终端而非简单子进程，以支持交互式命令、TTY 探测、工作目录切换与整组终止。

### 5.4 关键接口

```ts
// ---------- 消息模型：归一化内容块 ----------
type ContentBlock =
  | { type: 'text';        text: string }
  | { type: 'reasoning';   text: string }
  | { type: 'tool_use';    id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean };

interface Message {
  id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  blocks: ContentBlock[];
  createdAt: number;
}

// ---------- Provider：全链路流式 ----------
type StreamEvent =
  | { type: 'text_delta';      text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'tool_use_start';  id: string; name: string }
  | { type: 'tool_use_delta';  id: string; json: string }
  | { type: 'usage';           inputTokens: number; outputTokens: number }
  | { type: 'done';            stopReason: 'end_turn' | 'tool_use' | 'max_tokens' };

interface Provider {
  readonly id: string;
  stream(req: ChatRequest): AsyncIterable<StreamEvent>;
}

// ---------- Tool ----------
interface ToolSpec {
  name: string;
  description: string;
  inputSchema: JSONSchema;
}

interface ToolContext {
  sessionId: string;
  cwd: string;
  shell: ShellDescriptor;
  signal: AbortSignal;
  emit(e: HarnessEvent): void;
}

interface Tool {
  spec: ToolSpec;
  concurrency?: 'parallel' | 'exclusive';  // 默认 exclusive
  risk?: 'safe' | 'ask' | 'dangerous';     // 默认 ask
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}

// ---------- Policy：唯一权限收口 ----------
type Decision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; request: ApprovalRequest };

interface Policy {
  decide(call: ToolCall, ctx: ToolContext): Promise<Decision>;
}
```

### 5.5 事件模型

```ts
type HarnessEvent =
  | { type: 'turn.started';      turnId: string }
  | { type: 'assistant.delta';   turnId: string; text: string }
  | { type: 'tool.requested';    turnId: string; call: ToolCall }
  | { type: 'tool.decided';      turnId: string; callId: string; decision: Decision }
  | { type: 'tool.completed';    turnId: string; callId: string; result: ToolResult }
  | { type: 'context.compacted'; beforeTokens: number; afterTokens: number }
  | { type: 'turn.finished';     turnId: string; usage: Usage };
```

事件为系统唯一事实来源，同时供：界面渲染、审计日志、会话恢复、回放调试使用。

### 5.6 主循环

```ts
async function runTurn(session: Session, input: UserInput): Promise<void> {
  const turnId = newId();
  emit({ type: 'turn.started', turnId });
  session.append(userMessage(input));

  for (let step = 0; step < session.limits.maxSteps; step++) {
    // 1. 组 prompt（预算内，必要时先压缩）
    const req = await context.build(session, provider);

    // 2. 流式收流，边吐事件边累积内容块
    const { blocks, stopReason, usage } = await collectStream(provider.stream(req), turnId);

    session.append(assistantMessage(blocks));
    if (stopReason !== 'tool_use') break;

    // 3. 权限判定 → 分级并发执行 → 结果回灌
    const calls = blocks.filter(isToolUse);
    const results = await executor.runAll(calls, policy, ctx);
    session.append(toolMessage(results));

    await store.checkpoint(session);   // 断点续跑锚点
  }

  emit({ type: 'turn.finished', turnId, usage });
}
```

循环只是搬运，不含策略：压缩在 `context.build`，权限在 `executor.runAll`，持久化在 `store`。

### 5.7 跨进程通信契约

复用 `HarnessEvent`，不新增并行协议。

```ts
// 渲染进程 → Agent Host：命令
type HostCommand =
  | { type: 'turn.submit';    text: string; attachments?: FileRef[] }
  | { type: 'turn.abort';     turnId: string }
  | { type: 'approval.reply'; requestId: string; allowed: boolean }
  | { type: 'editor.context'; activeFile: string; selection?: Range; diagnostics: Diagnostic[] };

// Agent Host → 渲染进程：事件流（HarnessEvent 原样透传）+ 反向审批
type HostEvent =
  | HarnessEvent
  | { type: 'approval.request'; requestId: string; req: ApprovalRequest };
```

---

## 6. 跨平台实现要求

平台差异必须收敛至 `platform` 包，业务代码不得出现平台分支。

| 维度 | macOS | Windows | 实现要求 |
|---|---|---|---|
| Shell | `/bin/zsh -lc` | `pwsh -NoProfile` 或 Git Bash | 启动时探测，写入 `ToolContext.shell`，禁止硬编码 `bash` |
| 进程树终止 | 进程组 `-pgid` | Job Object 或 `taskkill /T /F` | 抽象 `killTree(pid)`，普通 kill 无法终止孙进程 |
| 换行符 | LF | CRLF | 写文件保留原文件 EOL，否则单行改动导致整文件 diff |
| 编码 | UTF-8 | 控制台可能为 GBK/CP936 | 子进程强制 UTF-8（代码页切换与 `PYTHONIOENCODING`） |
| 路径 | POSIX | 盘符、反斜杠、大小写不敏感 | 一律使用路径 API，禁止字符串拼接 |
| 长路径 | 无限制 | 默认 260 字符限制 | 超长时使用扩展前缀 |
| 权限模型 | POSIX 权限位 | ACL | 风险判定不得依赖文件权限位 |
| 文件监听 | FSEvents | ReadDirectoryChangesW | 统一使用跨平台监听库 |

> 换行符与进程树终止为高频事故源，须在 Kernel / Platform 层做成不可绕过的底层能力。

---

## 7. 技术选型与理由

### 7.1 界面层

**选定：Electron + React + Monaco Editor。**

| 方案 | Node 原生可用 | 安装包体积 | 自建 IDE 成本 | 判断 |
|---|---|---|---|---|
| Electron + Monaco | 是 | 约 120 MB | 中 | 选定 |
| Tauri + Monaco | 否，需打包 Node 边车 | 约 15 MB | 高 | 否决 |
| VS Code 扩展 | 是 | 依赖宿主 | 低 | 否决，形态不符 |
| Theia | 是 | 约 200 MB | 低但框架锁死 | 否决 |

理由：内核为 TypeScript，Agent 需执行命令、读写文件、管理依赖，Electron 主进程天然为 Node 运行时，可零成本复用内核；Tauri 后端为 Rust，须额外打包 Node 边车，进程管理、通信、打包、崩溃恢复复杂度翻倍。Theia 会将整体架构绑定于自有框架，而核心资产是 Agent 内核，界面仅为外壳。

### 7.2 其他选型

| 组件 | 选型 | 理由 |
|---|---|---|
| 包管理 | pnpm workspace | 单仓多包，依赖共享，磁盘友好 |
| 语言 | TypeScript（严格模式） | 接口即契约，跨层复用 |
| 终端 | node-pty | 真实 TTY，支持交互命令与整组终止 |
| 文件监听 | chokidar | 跨平台统一 |
| 语言服务 | monaco-languageclient | 复用 LSP 生态 |
| 打包 | electron-builder | 双端产物与签名流程成熟（dmg / nsis） |
| 持久化 | JSONL 追加写 + 快照文件 | 易调试，可流式读取，无需引入数据库 |

---

## 8. 工程结构

```
once-harness/
├─ packages/
│  ├─ core/               # 内核：message / event / session / loop / context（零依赖、零 IO）
│  ├─ platform/           # Shell 探测 / killTree / EOL / 编码 / 路径归一化
│  ├─ provider-anthropic/ # Messages API 适配：工具增量、缓存控制、推理内容
│  ├─ provider-openai/    # Chat Completions 适配：工具流式拼接、推理内容
│  ├─ tools-builtin/      # read / write / edit / glob / grep / bash
│  ├─ runtime/            # executor / policy / sandbox / store / mcp-client
│  └─ sdk/                # 供外部程序嵌入的薄封装
├─ apps/
│  ├─ cli/                # 无头入口，用于调试内核与 CI 集成测试
│  └─ desktop/            # 桌面应用
│     ├─ main/            # 窗口 + Agent Host 监管 + 自动更新
│     ├─ preload/         # 最小化能力暴露
│     ├─ agent-host/      # 独立进程入口，包一层 core
│     └─ renderer/        # React + Monaco + 对话面板 + 文件树
├─ docs/
└─ pnpm-workspace.yaml
```

**保留 `apps/cli` 的原因**：验证内核的最短路径，同时作为无头集成测试入口；界面开发期间用于区分问题出在内核还是界面。

---

## 9. 里程碑与验收

| 阶段 | 交付内容 | 验收标准 |
|---|---|---|
| M1 | `core` + `platform` + `apps/cli` + Mock Provider | CLI 完成「读取 → 修改 → 运行测试」闭环，且在 macOS 与 Windows 双端通过 |
| M2 | Executor 分级并发 + Policy 审批交互 | 危险操作需确认；拒绝后模型收到结构化错误并继续 |
| M3 | `apps/desktop` 骨架：窗口 + Monaco + 事件流渲染 | 界面内可见流式输出与工具调用过程 |
| M4 | 诊断回流 + Diff 审批 + 检查点恢复 | 改文件前可视化确认；进程异常退出后可续跑 |
| M5 | 上下文压缩 + MCP + 钩子 | 长会话不超上下文窗口；外部工具零改内核接入 |
| M6 | 双端打包、签名、自动更新 | macOS 与 Windows 安装包可直接分发 |

**顺序约束**：M1 必须在双平台各验证一轮后方可进入 M3。`shell` 探测与 `killTree` 抽象若出错，将在后续阶段演变为分散补丁。

---

## 10. 风险与待决策项

| 编号 | 类型 | 描述 | 应对 |
|---|---|---|---|
| R-1 | 风险 | macOS 公证与 Windows 代码签名证书申请周期较长 | 立项即启动证书流程，避免阻塞发版 |
| R-2 | 风险 | 上下文压缩策略可能丢失关键信息，导致模型行为退化 | 压缩结果落盘为事件，支持人工回溯与策略调参 |
| R-3 | 风险 | 工具并发执行为同一文件时产生竞态 | 写操作强制串行，只读操作不受限 |
| R-4 | 已决策 | 多 Agent 协作纳入后续版本，本期不实现 | 分层预留 Orchestration；`Session` 携带 `agentId`，`Store` 按 `agentId` 分区，事件模型可扩展（见 5.2） |
| R-5 | 已决策 | 本期不支持 Linux，平台范围限定为 macOS 与 Windows | 保持 `platform` 层跨平台抽象，但 Linux 适配不纳入范围；后续若追加，需重新评估文件监听上限与系统钥匙串可用性 |
| R-6 | 已决策 | 凭据优先使用系统钥匙串，环境变量作为兼容回退 | 回退须显式告警；凭据不得写入日志、事件或导出文件（见 NFR-3.4 / NFR-3.5） |
