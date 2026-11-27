# 模块：runtime

路径：`packages/runtime/src`
定位：把内核的抽象契约落地为可运行能力——注册、校验、执行、判权、落盘。

---

## 1. 文件职责

| 文件 | 职责 |
|---|---|
| `registry.ts` | 工具注册与去重 |
| `validate.ts` | 按 schema 子集校验模型给出的参数 |
| `policy.ts` | 默认权限策略 |
| `executor.ts` | 并发编排、超时、中断转发、结果截断 |
| `store.ts` | JSONL 事件日志与检查点快照 |

---

## 2. 执行器（executor）

### 2.1 批次策略

`runAll` 先按 `Tool.concurrency` 把调用切成批次：

- 连续声明 `parallel` 的调用合并为一批，用 `Promise.all` 并发。
- 其余（含默认的 `exclusive`）逐条串行。

**为什么不是「把并行的都并行」**：模型可能在一个响应里同时给出「写文件 A」和「读文件 A」。
若全部并发，读到的是旧内容。按批次保持相对顺序，能保证写操作之间、写与读之间的可见性符合模型预期。

**为什么不把读也强制串行**：模型一次给出 5 个 `read_file` 是常见行为，串行会让延迟翻 5 倍。

### 2.2 单次调用流水线

```
查注册表 -> 不存在则返回「未知工具」
  |
validateInput -> 失败则返回结构化错误，不执行
  |
policy.decide -> ask 则交 approver
  |
emit tool.decided（记录最终决定，含 allow/deny）
  |
deny -> 返回拒绝原因，不执行
  |
派生独立 AbortController（转发父 signal + 挂超时定时器）
  |
tool.execute
  |
结果按 maxResultChars 截断
```

### 2.3 超时与中断：双层保障

**第一层是通知**：每个调用派生自己的 `AbortController`，监听 `context.signal`（用户中断）与超时定时器，触发时 `abort()`。

**第二层是竞速**：`Promise.race([execution, guard])`。

只有第一层是不够的。工具若忽略 `ctx.signal`（新工具最常见的实现缺陷），`await tool.execute()` 会永久挂起，整个 Agent 卡死且用户无法感知。
竞速保证内核一定能拿回控制权；同时 `abort` 仍然发出，让守规矩的工具（如 `bash`，收到后 `killTree` 清理进程树）自己收敛资源。

配套注意：竞速失败后 `execution` 仍在后台运行，必须先 `execution.catch(() => undefined)`，
否则其后续 rejection 会触发 `unhandledRejection` 直接把进程打掉。

**新增工具仍然必须响应 `ctx.signal`**——竞速只是安全网，不是让工具偷懒的理由。

### 2.4 结果截断

默认 30,000 字符。超出时追加「已截断」提示。
**必须保留提示**：否则模型会以为这就是完整输出，基于残缺信息继续推理。

---

## 3. 权限策略（policy）

默认策略的判定顺序（先命中先返回）：

1. 命中 `denyList` -> `deny`
2. `risk === 'safe'` 且 `autoAllowSafe` -> `allow`
3. 其余 -> `ask`

**刻意不提供「dangerous 直接放行」开关**。需要更宽松行为时，应实现自定义 `Policy` 并在装配处替换，而不是在默认策略里加布尔开关——开关一旦存在，就会被打开。

新增工具时若不确定风险等级，保持默认的 `ask`。宁可多一次确认，不要在用户不知情时写文件。

---

## 4. 存储（store）

### 4.1 目录布局

```
<dataDir>/agents/<agentId>/sessions/<sessionId>/events.jsonl
<dataDir>/agents/<agentId>/sessions/<sessionId>/checkpoint.json
```

按 `agentId` 分区是为多 Agent 编排预留（需求文档 5.2）。本期 `agentId` 恒为 `main`。

### 4.2 为什么是 JSONL

- 追加写天然适配事件流，崩溃最多丢最后一行，不会损坏整个文件。
- 可直接 `tail`、`grep` 排查。
- 无需额外依赖，也不需要处理 schema 迁移。

**代价**：查询能力弱。当事件量达十万级、需要按条件检索时，再引入 SQLite 或列式存储。

### 4.3 写入必须串行

`appendEvent` 内部用 `appendFile`。并发的 `appendFile` 可能交错写入，产生半行 JSON 导致整个日志文件报废。

当前 `apps/cli/src/main.ts` 用 promise 链保证串行：
```ts
persistChain = persistChain.then(() => store.appendEvent(...))
```
**新增写入方时必须遵守同一约束**，或在 `JsonlStore` 内部自行加队列。

---

## 5. 坑位清单

| 坑 | 触发条件 | 规避 |
|---|---|---|
| 事件写到错误目录 | 调用 `appendEvent` 时未传 `sessionId` | 方法签名已强制要求三个参数 |
| 工具结果顺序错乱 | 并行批次返回后直接拼接 | `runAll` 末尾按原始 `calls` 重排 |
| 中断不生效 | 工具忽略 `ctx.signal` | 新增工具必须监听 signal 并清理资源 |
| 超时后进程残留 | 无 `killTree` 调用 | 参考 `bash.ts` 的实现 |
| 审批阻塞 CI | `ask` 遇到无 TTY 环境 | CLI 提供 `--yes`；IDE 侧应由 UI 承载审批 |
| schema 校验过严 | 模型传了 schema 未声明的字段 | 默认 `additionalProperties` 不拒绝，除非显式设为 `false` |

---

## 6. 待改进

- `JsonlStore` 应抽出 `EventStore` 接口，当前是具体类，替换需改调用方（`architecture.md` A-1）。
- 缺 `resume`：`loadCheckpoint` 已实现但没有命令使用它（A-3）。
- 缺工具级并发度上限：目前一个批次内的并行数量完全由模型决定，恶意或误用场景下可能一次拉起数十个进程。
