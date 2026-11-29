# 内核模块（`@once/kernel`）

内核是纯 TypeScript 库：跑循环、调工具、发事件、装插件。它不知道文件、网络、模型 SDK、UI 的存在。

- 源码：`packages/kernel/src`
- 公开入口：`packages/kernel/src/index.ts`（全部 re-export）
- 体量预算：**≤ 2600 行**（当前 2539 行，`npm run check` 统计非空非注释行）
- 依赖：零运行时依赖；禁止 `node:*`、`process`、`require`、上层包 import

---

## 1. 源文件地图

| 文件 | 职责 | 修改时注意 |
| --- | --- | --- |
| `messages.ts` | 内容块、Message、SessionView、Usage、终止原因 | 内容块是跨插件语言，只增不改 |
| `events.ts` | 事件类型、信封、`EventBus` | durable 语义与 seq 是事实来源 |
| `hooks.ts` | 钩子类型、决策聚合、`HookBus` | `tool.before` 必须 fail-closed |
| `schema.ts` | JSON Schema 子集校验 | 新增关键字属于契约变更 |
| `tool.ts` | Tool / ToolSpec / ToolContext / Preview | `inputSchema` 是给模型的契约 |
| `provider.ts` | Provider 增量协议与请求结构 | Provider 不解析、不执行工具 |
| `store.ts` | SessionStore / SessionSummary 契约 | 实现插件不依赖内核内部 |
| `plugin.ts` | PluginContext / Command / RegistrySnapshot / Plugin | 插件作者唯一 API 面 |
| `registry.ts` | 工具/Provider/命令/Store 注册表 | owner、暂存、原子提交、冲突 |
| `operations.ts` | 插件在途操作计数、abort 信号、等待归零 | drain 只在这里计数；内核不决定卸载策略 |
| `session.ts` | 消息状态、事件折叠、重放修复 | 不能在这里写磁盘 |
| `dispatch.ts` | 工具校验、权限、审批、执行、超时、截断 | 模型影响世界的唯一出口 |
| `loop.ts` | 一次 turn 的编排 + assistant 流组装 | 禁止加入策略 if-else |
| `harness.ts` | 门面：会话、turn、插件上下文、事件、取消 | 宿主唯一入口 |
| `utils.ts` | Logger、Limits、错误、用量合并 | 默认值属于契约 |
| `index.ts` | 公开导出 | 删除导出是破坏性变更 |

---

## 2. 创建内核与宿主如何接

```ts
import { createHarness } from '@once/kernel';

const harness = createHarness({
  harnessVersion: '0.1.0',
  newId: (prefix) => `${prefix}-${crypto.randomUUID()}`, // 宿主注入
  now: () => Date.now(),                                 // 可选，测试注入
  logger,
  limits: { maxSteps: 40 },
  defaultProviderId: 'anthropic',
  approve: approvalBridge,
});

harness.subscribe((event) => store.append(event)); // 宿主消费 durable 事件
```

内核自身不生成随机数、不读时间、不写日志；这些都通过宿主注入，保证测试确定性。

### 插件上下文

```ts
const ctx = harness.createPluginContext({
  id: '@once/plugin-tools-fs',
  dataDir: '/home/user/.once/plugins/tools-fs',
  config: { maxFileBytes: 1_000_000 },
  logger,
});
await plugin.setup(ctx);       // 注册只进暂存区
harness.commitPlugin(plugin.id); // 原子提交
```

失败时宿主调用 `harness.revokePlugin(id)`；成功装载后关闭时同样先 `plugin.dispose()` 再 `revokePlugin`。`revokePlugin(id, { timeoutMs })` 可为 `onDispose` 清理设置上限；超时后仍强制撤销注册表、钩子、订阅与在途操作。

---

## 3. 一个 turn 的实现时序

`harness.runTurn(sessionId, input)`：

1. 检查会话是否存在、是否已有活跃 turn；有则抛 `HarnessError('session_busy')`。
2. 创建 `AbortController`，登记 `turnId → entry`，供 `cancelTurn` 与 `activeTurnIds()` 使用（宿主 reload 策略据此默认拒绝或 force 中止）。
3. emit `turn.started`（durable）并 `session.apply`：追加 user 消息，状态 running。
4. 进入 `runTurn()`（`loop.ts`）：
   - 执行 `turn.start` 钩子（观察型）。
   - 每一步：
     1. `session.buildContextDraft(registry.listTools())`
     2. `hooks.run('context.build')`：插件可加系统段、压缩消息、过滤工具
     3. `registry.resolveProvider(model, defaultProviderId)`；找不到 → `no_provider` 错误
     4. `collectAssistant(provider.stream(...))`：按 `index` 组装内容块，发 transient 增量
     5. 若已 abort → 结束为 aborted，不提交半截 assistant
     6. emit `message.committed` 并应用到会话
     7. 没有 `tool_call` → `stop`
     8. `dispatchCalls(...)` → 按原顺序 emit `tool.completed` 并应用
     9. 若已 abort → aborted；否则下一步
   - 自然耗尽 `maxSteps` → `max_steps`
5. 任何异常：abort 导致 → `aborted`；否则 → `error`（记录 message）。
6. emit `turn.finished`（durable）并应用：会话回 idle 或 interrupted。
7. 执行 `turn.end` 钩子（观察型）。
8. finally 清除活跃 turn 登记。

终止原因：`stop` / `max_steps` / `aborted` / `error`。

### assistant 流组装

- Provider 只发 `text/reasoning/tool_call_start/tool_call_delta/usage/finish` 增量。
- 内核按 `index` 累积内容块，按 **index 首次出现顺序** 生成 `ContentBlock[]`。
- 工具参数 JSON 在流结束后统一 `JSON.parse`：
  - 空串 → `{}`
  - 合法 → 解析结果
  - 非法 → 保留原始字符串；dispatch 会识别为 `invalid_json`，不执行
- usage 在一步内取最后一条，跨步求和。

---

## 4. 会话与重放

### 折叠规则

| durable 事件 | 折叠结果 |
| --- | --- |
| `session.created` | 记录 cwd / model（只取第一条） |
| `session.model.changed` | 更新 model；不追加消息 |
| `turn.started` | 追加 user 消息，status = running |
| `message.committed` | 追加 assistant 消息 |
| `tool.completed` | 追加一条只含一个 `tool_result` 块的 tool 消息 |
| `turn.finished` | status = idle；aborted/error → interrupted |
| 未知类型 | 忽略 |

重放先过滤出目标会话的事件（fallback.id 或首条事件的 sessionId），再按 `seq` 排序折叠。`session.created` 缺失时可用 fallback（id/cwd/model）补全；两者都没有则拒绝重放。

### 半截 turn 修复

若折叠后 status 仍是 `running`（没有 `turn.finished`）：

1. 标记 `interrupted`。
2. 找到最后一条 assistant 消息里的每个 `tool_call`。
3. 在后续消息中查找对应 `callId` 的 `tool_result`。
4. 缺失的调用追加一条 `isError: true`、内容为「会话在工具执行前中断」的 tool 消息。

**只修内存历史，不改写日志，不自动重试工具。** 模型下一轮看到错误结果后自行规划。

### 恢复后继续

`harness.replaySession(events, fallback)` 会恢复 seq 并执行 `session.start` 钩子。之后直接 `handle.run()` 即可；新事件从 `lastSeq + 1` 开始。

### 状态语义

- `running`：有活跃 turn（同一会话同时只允许一个）。
- `interrupted`：重放时发现未完成 turn，或最近一次 turn 以 aborted/error 结束。
- `idle`：没有活跃 turn；可以直接提交下一次输入。

---

## 5. 工具调度（`dispatch.ts`）

### 阶段一：按调用顺序规划

对每个 `ToolCall`：

1. emit `tool.requested`（durable）。
2. 已 abort → `[aborted]`。
3. 在白名单 `draft.tools` 中找 spec；找不到 → `[tool_not_allowed]`（策略过滤是真过滤）。
4. `registry.resolveToolWithOwner(name)`；找不到（工具被卸载/暂停）→ `[tool_unavailable]`。
   解析结果带 owner，执行期间登记为插件在途操作；插件 drain 的 abort 会触发工具 `signal`。
5. 校验输入：
   - 字符串输入但 schema 不接受 string → `[invalid_json]`（原始 JSON 解析失败）
   - schema 不通过 → `[invalid_input]`，逐条给出路径与原因
6. 运行全部 `tool.before` 钩子，聚合 `deny > ask > allow`；无判定默认 ask。
7. emit `tool.decided`（含 `decision` 与 `source: 'hook' | 'default'`）。
8. deny → 拒绝结果，不审批、不执行。
9. ask → 调 `tool.preview?`（失败忽略）→ 审批 → `approval.resolved` 钩子；拒绝/超时/取消 → 拒绝结果。
10. allow → 进入执行计划。

> 实现取舍：所有调用先规划完，再统一执行。审批会集中出现，但事件顺序、授权顺序和测试确定性更好。

### 阶段二：执行

- 连续只读调用并发执行，受 `maxParallelTools` 限制。
- 写调用（`readOnly !== true`）按调用顺序串行。
- 只读批次全部结束后才开始后续写调用。
- 结果保持在调用数组中的原始下标。

单个工具执行：

- `signal` 由 turn 的 AbortSignal、插件 drain 的 abort 信号与工具超时共同驱动。
- 超时：先 abort，再用 `Promise.race` 夺回控制权；工具不响应 abort 也不会挂住内核。
- 插件卸载导致的中止 → `[aborted] 工具 X 随插件卸载中止`，turn 继续。
- 抛异常 → `[tool_error] 工具 X 执行失败: ...`，不中断 turn。
- 结果规范化为字符串；超过 `maxToolOutputChars` 截断并追加 `[... 已截断 N 个字符]`。

### 阶段三：收尾

- 内核按原顺序返回 `{call, result, executed}`。
- `tool.after` 只对真正执行过的调用触发，异常只记日志。
- `loop.ts` 负责按原顺序 emit `tool.completed` 并应用到会话，保证历史顺序与调用顺序一致。

---

## 6. 注册表（`registry.ts`）

- 每个注册都带 owner（插件 id）。
- `beginStaging(owner)` → register → `commit(owner)`：
  - 提交前检测工具名、Provider id、命令名冲突；仓库只允许一个活跃 SessionStore。
  - 任一冲突抛 `RegistryConflictError`（`HarnessError.code === 'conflict'`），整体不生效，暂存区被丢弃。
- `revoke(owner)` 原子删除该 owner 的全部贡献。
- `suspend(owner, true)`：工具解析、`listTools`、`snapshot`、Provider/命令解析立即忽略该插件。
- `resolveToolWithOwner` / `resolveProvider`（带 `owner`）/ `resolveCommandWithOwner`：供 loop 与 dispatch 登记在途操作。
- `getStore()` / `getStoreOwner()`：宿主据此选择 store 并校验 `config.store`。
- `PluginContext.resolveProvider(model)` 向插件暴露只读解析（M4-04 模型摘要使用）；插件拿不到注册表对象，也不能借此提交 turn。
- 快照是不可变数组，遍历期间不会看到半个注册表。

Provider 解析：

- `model` 形如 `<providerId>/<modelId>`：按前缀找 Provider，传给 Provider 的 `ChatRequest.model` 是去掉前缀的 modelId。
- 无前缀：用 `defaultProviderId`；未配置时，仅当恰好一个活跃 Provider 才选中。

---

## 7. 钩子与事件总线

### HookBus

- 条目按 `priority` 升序、同优先级按注册顺序排序。
- 每次调用复制当前活跃条目（排除暂停/已撤销插件），调用过程中新注册不会插入本轮。
- 观察型 `run()`：顺序 await，单个异常只记日志。
- 决策型 `decideToolBefore()`：顺序执行；任一条目抛错 → 该条目按 deny 处理，继续聚合；最终 `deny > ask > allow`。
- `register` 返回取消函数；暂存期注册、提交后取消都有效。
- `commit` / `rollback` / `revokeOwner` / `suspendOwner` 与注册表语义一致。

### EventBus

- seq：每个会话独立从 1 递增；`sessionId === ''` 的宿主级事件使用独立计数。
- `restoreSeq` 只在更大时推进，用于恢复后的续编。
- 订阅回调同步执行、只读，异常被捕获并记日志。
- 订阅也支持 owner 暂存/提交/撤销/暂停；卸载后不再收到事件。
- 实时事件类型是已知事件并集；未知事件只允许从存储读入（`StoredEvent`）。
- `plugins.changed` 是宿主级事件：`sessionId` 为空串、`durable: false`，不会进入会话日志。

### 在途操作（`operations.ts`）

`PluginOperations` 让宿主 drain 插件时有确定的等待对象：

| 操作类型 | 登记位置 |
| --- | --- |
| `tool` | `dispatch.ts` 单个工具执行 |
| `provider` | `loop.ts` 一次 `provider.stream` |
| `command` | `harness.invokeCommand` |
| `hook` | `HookBus` 每次处理器调用 |

- `begin(owner, kind)` 返回 `{ signal, end() }`；`end()` 幂等。
- `abort(owner)` 触发该插件所有在途操作的 `signal`；工具/Provider/命令应据此提前结束。
- `wait(owner, { timeoutMs, kinds })` 等待归零；`timeoutMs <= 0` 表示不设超时。abort 模式可只等待 `tool/provider/command`，钩子不阻塞卸载。
- `revoke(owner)` 清空记录并唤醒等待者；`harness.revokePlugin` 会调用它，避免强制卸载后泄漏计数。
- Provider 流被 abort 时，`runTurn` 以 `aborted` 结束；工具被 abort 时只把错误回灌给模型，turn 继续。

---

## 8. 不变量与预算

修改内核时逐条自检：

1. 没有 `node:*` / `process` / `require` / 上层 import。
2. 没有把策略（权限、压缩、提示词、存储）写进 `loop.ts`。
3. 状态变化都有 durable 事件，并由同一份事件折叠。
4. 工具是模型影响世界的唯一通道。
5. 所有注册带 owner，可原子撤销。
6. 契约字段只增不改；新增关键字/事件/字段要同步 architecture.md。
7. 内核代码（非空非注释）≤ 2500 行。

门禁：`node scripts/check-kernel.mjs`（同时检查只有 `@once/host` 与 `@once/plugin-sdk` 依赖内核）。超预算时先考虑把逻辑移到宿主（例如插件生命周期策略），**不要为了塞进内核而删测试或压注释**。

---

## 9. 限制默认值与错误码

| 限制 | 默认值 | 说明 |
| --- | ---: | --- |
| `maxSteps` | 40 | 每 turn 最多 Provider 往返次数 |
| `toolTimeoutMs` | 120000 | 单工具执行上限 |
| `approvalTimeoutMs` | 300000 | 审批等待上限；超时视为拒绝 |
| `maxToolOutputChars` | 30000 | 工具结果截断阈值 |
| `maxParallelTools` | 4 | 只读并发上限 |
| `setupTimeoutMs` | 5000 | 宿主装载插件使用 |
| `drainTimeoutMs` | 30000 | 宿主 drain 等待在途操作的上限；超时转 abort |
| `disposeTimeoutMs` | 2000 | 插件 `dispose` / `onDispose` 清理上限；超时强制撤销 |

`harness.setSessionModel(sessionId, model)` 在会话空闲时写入 durable 的 `session.model.changed`，后续 turn 与重放都使用新模型；活跃 turn 中返回 `session_busy`，空模型返回 `invalid_model`。

`HarnessError.code`：`session_busy`、`invalid_model`、`no_provider`、`provider_error`、`aborted`、`tool_not_found`、`tool_timeout`、`conflict`、`staging_closed`、`invalid_plugin_event`、`plugin_unloaded`、`unknown_session`、`unknown_command`。

工具结果错误前缀：`tool_not_allowed`、`tool_unavailable`、`invalid_json`、`invalid_input`、`permission_denied`、`aborted`、`tool_timeout`、`tool_error`。

---

## 10. 如何安全地扩展内核

先问四个问题（architecture.md §2.1）：

1. 它是机制还是策略？
2. 它是契约还是实现？
3. 没有它能否加载/运行其它插件？
4. 是否存在第二个同样合理的实现？

只有全部指向“必须是内核”时才改内核，并且：

1. 先改 [architecture.md](../../architecture.md)（契约）。
2. 再改类型与实现，保持只增不改；破坏性变更提升 `apiVersion`。
3. 补内核测试（正常 + 失败路径）。
4. 更新 [plugin-api-reference.md](../plugin-api-reference.md)、本页、[progress.md](../../progress.md)。
5. 跑 `npm run verify`，确认 LOC 与不变量门禁通过。

否则优先做成插件：Provider、工具、策略、提示词、压缩、存储、MCP 都已有明确落点。

---

## 11. 测试对应关系

| 能力 | 测试文件 |
| --- | --- |
| 钩子顺序、聚合、fail-closed、暂存 | `packages/kernel/test/hooks.test.ts` |
| 事件 seq、订阅生命周期 | `packages/kernel/test/events.test.ts` |
| 注册表暂存/冲突/撤销/暂停 | `packages/kernel/test/registry.test.ts` |
| 折叠、重放、半截 turn、未知事件 | `packages/kernel/test/session.test.ts` |
| 闭环、审批、拒绝、超时、截断、取消、并发、并行/串行 | `packages/kernel/test/loop.test.ts` |
| 直接调度、白名单外工具、并发上限、preview 失败 | `packages/kernel/test/dispatch.test.ts` |
| 在途操作计数/等待/abort、Provider/工具/命令随插件中止 | `packages/kernel/test/operations.test.ts` |
| 活跃 turn 登记与取消 | `packages/kernel/test/loop.test.ts`、host `hotplug.test.ts` |

测试替身与写法见 [testing.md](../testing.md)。
