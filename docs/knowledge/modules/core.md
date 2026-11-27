# 模块：core

路径：`packages/core/src`
定位：内核。零 IO、零依赖、可纯内存测试。

---

## 1. 文件职责

| 文件 | 职责 | 改动风险 |
|---|---|---|
| `types.ts` | 归一化消息、内容块、工具 schema 子集 | 高：所有 Provider 与存储都依赖它 |
| `events.ts` | 事件联合类型 | 高：破坏兼容性会让旧日志无法回放 |
| `policy.ts` | 权限判定与审批抽象 | 中 |
| `provider.ts` | Provider 契约与流事件 | 高 |
| `tool.ts` | 工具与 `ToolContext` 契约 | 高 |
| `messages.ts` | 消息构造函数 | 低 |
| `session.ts` | 会话状态容器 | 中 |
| `context.ts` | 请求组装、预算收敛与摘要触发 | 中 |
| `summarizer.ts` | 历史摘要策略（默认提取式） | 低 |
| `hooks.ts` | 生命周期钩子契约 | 中 |
| `loop.ts` | 主循环、收流、工具调用编排 | 高：改错会导致死循环或丢消息 |
| `utils.ts` | ID 生成、token 估算、截断 | 低 |

---

## 2. 关键设计点

### 2.1 消息归一化：工具结果统一为 `tool` 角色

各厂商的表示方式不同（Anthropic 把 `tool_result` 放在 user 消息内容里，OpenAI 用独立的 `tool` role）。
内核统一表示为「一条 `role: 'tool'` 的消息，内含若干 `tool_result` 块」，
**由 Provider 适配层负责翻译**。

后果：新增 Provider 时必须实现「把 `tool` 消息翻译成厂商格式」，这是接入新模型最容易遗漏的一步。
验证方法：跑一个包含两次连续工具调用的场景，若第二轮模型看不见工具结果，多半是这里没翻译。

### 2.2 工具参数的增量拼接

流式场景下，各厂商都无法一次性给出完整的工具参数对象，只能给出 JSON 字符串片段。
`loop.ts` 的 `collect()` 用 `tool_use_start` 建立槽位，用 `tool_use_delta` 累加字符串，流结束后统一 `JSON.parse`。

解析失败**不会中断整轮**：该调用被标记 `parseError`，跳过执行器，直接产出一条 `isError` 的工具结果回灌模型。
见 `executeCalls()`。

### 2.3 上下文压缩（摘要而非丢弃）

触发条件：`session.tokenCount() > maxContextTokens * compactAt`，默认 `compactAt = 0.7`。

策略：

1. 保留首条 user 消息（原始任务）。
2. 从最新往回保留，直到接近预算。
3. 中间被跳过的消息交给 `Summarizer` 压成一条 `[历史摘要]` 消息，位置在 head 之后。

**为什么不用「超限才压」**：等到超限时最后一次请求可能已被厂商拒绝，用户看到的是硬报错。
提前在 70% 触发，换取不会硬失败。

**摘要器是可替换策略**：

| 实现 | 成本 | 保真度 | 适用 |
|---|---|---|---|
| `ExtractiveSummarizer`（默认） | 零 | 中：保留「做过什么」，丢失参数细节 | 绝大多数会话 |
| 自定义（如调用模型） | 一次模型调用 | 高 | 长任务、需要精确回溯 |

由于摘要器可能是异步的，`ContextManager.build()` 是 `async` 的，`runTurn` 中必须 `await`。

**两道保护**：
- 摘要自身限制在预算的 20% 以内，避免「压缩完仍然超限」。
- 摘要器抛错时降级为直接丢弃，不阻断请求。

### 2.4 token 估算是粗略值

`utils.ts` 的 `estimateTokens` 用 `字符数 / 3` 估算。
真实值只相信 Provider 返回的 `usage`。估算仅用于预算水位判断，**不要用它做计费或严格限制**。

---

## 3. 坑位清单

| 坑 | 触发条件 | 规避方式 |
|---|---|---|
| **纯对话轮次无法恢复** | 只在「工具执行后」保存检查点 | `runTurn` 结束时必须再保存一次；否则没有工具调用的轮次不产生 `checkpoint.json`，`--resume` 直接失败（已修复） |
| 数组下标可能为 `undefined` | 开启 `noUncheckedIndexedAccess` 后遍历数组 | 用 `for...of` 或先判空；不要写 `arr[i].foo` |
| 工具结果顺序被打乱 | 并行执行后直接 `push` | 执行器按原始 `calls` 顺序重排（见 `runtime/executor.ts`） |
| 空工具结果导致模型重复调用 | 工具返回空字符串 | 工具应返回明确的「没有找到」类文案，而非空串 |
| `structuredClone` 失败 | 消息块里放了函数或类实例 | `ContentBlock` 必须保持纯数据结构 |
| 事件字段语义变更 | 直接改 `events.ts` 既有分支 | 新增 `type`，不要改旧字段 |

---

## 4. 公共接口速查

从 `@once-harness/core` 导出：

- 类型：`Message`、`ContentBlock`、`ToolSpec`、`ToolCall`、`ToolResult`、`Usage`、`RiskLevel`
- 契约：`Provider`、`Tool`、`ToolContext`、`ToolExecutor`、`Policy`、`Approver`、`ShellDescriptor`
- 运行时：`Session`、`ContextManager`、`runTurn`
- 事件：`HarnessEvent`、`EventSink`、`StopReason`
- 工具：`newId`、`estimateTokens`、`truncate`、`defaultSummary`

---

## 5. 测试

位置：`packages/core/test/loop.test.ts`，运行 `npm test`。

测试完全在内存中进行，用一个脚本化的 `Provider` 和一个记录型的 `ToolExecutor` 替身，
**不触碰文件系统与子进程**。这既是快速反馈手段，也是「内核零 IO」不变量的守卫。

| 用例 | 守护的不变量 |
|---|---|
| 一次工具调用后正常结束 | 消息序列为 user -> assistant -> tool -> assistant |
| 工具参数非法 JSON | 不进入执行器，产出 error 结果回灌（不中断整轮） |
| 永不停歇的工具调用 | `maxSteps` 截断，`stopReason=max_steps` |
| 已中断的信号 | 不发起模型调用，只追加 user 消息 |
| 上下文超出预算 | 产生 `context.compacted` 事件 |

新增内核行为时，优先在这里补一个用例而不是加集成测试——
集成测试覆盖不到「事件序列是否正确」这类契约级断言。

**注意**：若测试开始需要 mock `node:fs`，说明有 IO 漏进了 `core`，应先修架构而不是修测试。

---

## 6. 修改检查清单

改 `core` 前请自问：

1. 是否引入了 `node:*` 导入？如果是，方案错了，应改为接口注入。
2. 是否在 `runTurn` 里加了策略分支？如果是，考虑放到 `ContextManager` / `Executor` / 回调里。
3. 是否改变了 `HarnessEvent` 既有字段？如果是，旧日志将无法回放，需要迁移方案。
4. 是否所有新增路径都有对应的错误回灌（而非直接抛出）？只有 Provider 级故障才应中断整轮。
