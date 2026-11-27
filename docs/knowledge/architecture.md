# 架构说明

本文回答：系统如何分层、一次对话如何流动、哪些约束不可违背、想做新东西该改哪里。

---

## 1. 分层与依赖方向

```
apps/cli              （当前唯一入口，M3 将新增 apps/desktop）
  |
  v
packages/runtime      执行器 / 策略 / 注册表 / 存储
packages/tools-builtin 内置工具
packages/platform      shell 探测 / 进程树终止 / EOL / 路径 / 编码
  |
  v
packages/core         消息 / 事件 / 会话 / 上下文 / 循环（零 IO、零依赖）
```

依赖方向严格向下，且**只有向下**：

| 包 | 允许依赖 | 禁止依赖 |
|---|---|---|
| `core` | 无（仅 TypeScript 标准库类型） | 任何 `node:*` 模块 |
| `platform` | `core` 的类型 | `runtime`、`tools-builtin` |
| `runtime` | `core` | `tools-builtin`（工具由调用方注入） |
| `tools-builtin` | `core`、`platform` | `runtime` |
| `apps/*` | 全部 | — |

**为什么 `core` 必须零 IO**：循环、会话、上下文预算是最容易出错的逻辑（步数、中断、压缩边界）。零 IO 使这些逻辑可以在毫秒级用纯内存数据测试，而不需要 mock 文件系统。一旦 `core` 里出现 `fs.readFile`，这条测试路径就消失了。

**为什么 `runtime` 不依赖 `tools-builtin`**：注册表接收的是 `Tool` 实例，而不是导入具体工具。这样新增工具不需要改 `runtime`，也让 MCP 外部工具与内置工具走完全相同的执行路径。

---

## 2. 不可违背的不变量

违反任意一条都会导致架构退化，改动前请先确认不破坏它们。

### 不变量 1：内核零 IO

`packages/core` 下不得出现 `node:fs`、`node:child_process`、`node:http` 等导入。
需要外部能力时，通过接口注入（参见 `core/tool.ts` 的 `ToolContext`、`core/loop.ts` 的 `ToolExecutor`）。

### 不变量 2：事件是唯一事实来源

状态变化必须先产生 `HarnessEvent`，再由订阅方（渲染器、存储）消费。
禁止出现「UI 直接改状态」或「存储先于事件写入」的路径。
新增事件必须使用新的 `type` 字面量，**不得修改既有事件的字段语义**，否则旧日志无法回放。

### 不变量 3：能力单一出口

模型影响外部世界只能通过 `Tool.execute`。
权限判定（`Policy`）与审计（`tool.decided` 事件）都挂在这个边界上。
**不要为模型提供 `eval`、`shell` 之外的通用逃逸口**；需要新能力就新增工具，并在工具内收口。

### 不变量 4：循环不做策略

`runTurn` 只负责编排：组 prompt -> 收流 -> 落消息 -> 调执行器。
压缩在 `ContextManager.build`，权限在 `DefaultToolExecutor.runOne`，持久化在 `onCheckpoint`。
**往 `runTurn` 里加 if-else 分支是架构退化的典型信号。**

### 不变量 5：平台差异只出现在 `platform` 包

除 `packages/platform` 外，任何地方都不应出现 `process.platform` 判断。
业务代码只使用 `ShellDescriptor`、`killTree`、`applyEol`、`resolveToolPath` 等抽象。

---

## 3. 一次 turn 的数据流

```
CLI
 └─ runTurn(session, input, deps)
     ├─ emit turn.started
     ├─ session.append(userMessage(input))
     └─ while steps < maxSteps:
         ├─ context.build(session) ──────────► ChatRequest
         │    └─ 超出预算时裁剪，并返回 compaction 信息
         │         └─ emit context.compacted
         ├─ provider.stream(request) ────────► StreamEvent 流
         │    └─ collect() 边累积 blocks 边 emit assistant.delta
         ├─ session.append(assistantMessage)
         ├─ 若非 tool_use ──► 跳出循环
         ├─ emit tool.requested（每个调用一条）
         ├─ executor.runAll(calls, ToolContext)
         │    └─ 每个调用：
         │        validateInput      ── 失败则直接产出 error 结果
         │        policy.decide      ── allow / ask / deny
         │        approver.request   ── 仅当 ask
         │        emit tool.decided
         │        tool.execute       ── 带超时与中断转发
         │        结果截断
         │        emit tool.completed
         ├─ session.append(toolResultMessage)
         └─ onCheckpoint(session) ──► store.saveCheckpoint
     └─ emit turn.finished
```

关键点：`provider.stream` 与 `executor.runAll` 是**仅有的两个异步边界**。
所有中断（`AbortSignal`）都从 `deps.signal` 一路转发到这两个边界，中间不吞异常。

---

## 4. 扩展点

| 我想… | 改哪里 | 明确不要改 |
|---|---|---|
| 接入新模型厂商 | 新建 `packages/provider-<name>`，实现 `Provider` | 不改 `core/loop.ts` |
| 新增工具 | 新建工具文件，加入 `builtinTools` 或自行注册 | 不改 `runtime/executor.ts` |
| 接入外部工具 | 实现 MCP server，用 `--mcp` 启动并注册 | 不改内核；与内置工具同构 |
| 改变执行行为 | 实现 `Hooks` 并注入 `TurnDeps` / 执行器 | 不改 `runTurn` 主体 |
| 新增事件 | 在 `core/events.ts` 追加联合类型分支 | 不改既有事件字段 |
| 换持久化方案 | 当前需先为 `JsonlStore` 抽出接口（见待改进） | 不改 `core/loop.ts` |
| 换 UI（IDE） | 订阅 `HarnessEvent`，复用同一渲染语义 | 不改任何逻辑层 |
| 换权限策略 | 实现 `Policy` 接口，注入执行器 | 不改工具实现 |

---

## 5. 失败模型

| 失败类型 | 处理方式 | 是否中断循环 |
|---|---|---|
| 工具参数不符合 schema | 产出 `isError` 结果回灌模型 | 否，模型可自我纠正 |
| 工具执行抛异常 | 同上，附带异常信息 | 否 |
| 工具超时 | `Promise.race` 夺回控制权 + `abort` 通知工具清理，产出 error 结果 | 否 |
| 工具忽略 `signal` 而挂起 | 竞速兜底，不会拖死整轮 | 否 |
| 权限被拒绝 | 产出 error 结果，说明拒绝原因 | 否 |
| 模型返回非法工具参数 JSON | 不进入执行器，直接产出 error 结果 | 否 |
| Provider 流异常 | emit `turn.failed` 后抛出 | 是 |
| 用户中断 | 循环在下一个检查点退出，`stopReason=aborted` | 是 |
| 达到步数上限 | `stopReason=max_steps` | 是 |

设计意图：**只要问题可以由模型自己修正，就不要中断整轮**。中断意味着用户必须重新发起任务，代价远高于多一次模型往返。

---

## 6. 待改进（已知的架构债）

| 编号 | 问题 | 影响 | 建议时机 |
|---|---|---|---|
| A-1 | `JsonlStore` 是具体类，未抽接口 | 换存储需改调用方，违反扩展点承诺 | M2 前 |
| A-2 | ~~上下文压缩是「裁剪丢弃」而非「摘要」~~ | 已实现提取式摘要（可替换为模型摘要） | 已完成 |
| A-3 | ~~尚无 `resume` 命令~~ | 已由 `--resume <sessionId>` 解决 | 已完成 |
| A-4 | 单进程运行，未隔离 Agent Host | 崩溃会带走整个 CLI/IDE | M3 |
| A-5 | `bash` 用 `child_process` 而非 pty | 不支持交互式命令与 TTY 探测 | M2 |
| A-6 | ~~Provider 无请求级超时~~ | 已实现首字节超时（60s，不限制流式读取时长） | 已完成 |
| A-7 | 无自动重试 | 网络抖动直接导致整轮失败 | 视需要，且应在 Provider 之上实现 |

---

## 7. 进程模型（实际实现）

需求文档 5.3 描述的是「Electron `utilityProcess` + IPC」。**实际实现改成了本地 HTTP + SSE**，这里记录真实状态。

```
┌──────────────────────────────────────────────────────┐
│ Electron 主进程（可选薄壳）                           │
│  拉起后端 · 开窗口 · 退出时清理                        │
└────────────────────────┬─────────────────────────────┘
                         │ spawn（tsx server.ts）
                         ▼
┌──────────────────────────────────────────────────────┐
│ 后端进程（Node）: apps/desktop/src/server.ts          │
│  HTTP 服务 · SSE 广播 · 审批挂起                       │
│  core loop · provider · executor · policy · store     │
└────────────────────────┬─────────────────────────────┘
                         │ HTTP / SSE（127.0.0.1）
                         ▼
┌──────────────────────────────────────────────────────┐
│ 浏览器 / BrowserWindow                                │
│  文件树 · Monaco · 对话面板 · 审批卡片                 │
│  contextIsolation: true, nodeIntegration: false        │
└──────────────────────────────────────────────────────┘
```

**为什么偏离原设计**：Electron 二进制属于原生依赖，一旦安装失败，整块界面就无法验证。HTTP 方案让界面可在任意浏览器验证，Electron 退化为薄壳。详见 `modules/desktop.md` 第 1 节与 ADR-014。

**保留的安全约束**：

- 渲染层不含 Node 能力（`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`）。
- Agent 与界面之间只有显式契约（HTTP 路由 + 事件流），没有共享内存状态。

**尚未兑现的原始设计**：

- Agent 与 HTTP 服务仍同进程，未拆为独立宿主（A-4）。
- 工具沙箱使用 `child_process` 而非 pty（A-5）。
