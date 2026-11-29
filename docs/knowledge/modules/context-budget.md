# 上下文预算插件（`@once/plugin-context-budget`）

长会话超过阈值时，把较早消息替换为摘要（默认提取式，可选模型摘要）；**只改本轮请求视图，不改写事件日志**。

- 源码：`plugins/context-budget/src`
- 公开入口：`@once/plugin-context-budget`
- 体量预算：≤ 800 行（当前约 430 行）
- 状态：M1-08 已实现；M4-04 增加模型摘要

---

## 1. 配置

```json
{
  "pluginsConfig": {
    "@once/plugin-context-budget": {
      "enabled": true,
      "maxInputTokens": 100000,
      "keepRecentMessages": 8,
      "keepFirstUser": true,
      "summaryMaxChars": 2000,
      "charsPerToken": 4,
      "summarizer": "extractive",
      "modelMaxInputChars": 8000,
      "modelTimeoutMs": 15000,
      "maxModelCallsPerSession": 10
    }
  }
}
```

| 键 | 默认 | 说明 |
| --- | ---: | --- |
| `enabled` | true | 关闭后完全不改 draft |
| `maxInputTokens` | 100,000 | 估算超过即尝试压缩 |
| `keepRecentMessages` | 8 | 希望保留的最近消息数 |
| `keepFirstUser` | true | 保留首条用户消息（原始任务） |
| `summaryMaxChars` | 2000 | 摘要上限 |
| `charsPerToken` | 4 | 粗略 token 估算：字符数 / 该值 |
| `summarizer` | `extractive` | `extractive` 默认；`model` 用当前 Provider 生成摘要 |
| `modelMaxInputChars` | 8,000 | 模型摘要输入的字符上限 |
| `modelTimeoutMs` | 15,000 | 单次摘要请求超时；超时回退提取式 |
| `maxModelCallsPerSession` | 10 | 每会话最多调用模型摘要的次数（0 = 只用提取式） |

这是视图策略，不是内核行为；移除插件即回传完整历史，超窗由 Provider 报错。

---

## 2. 算法

`context.build` 中：

1. 估算 system + tools + messages 的 token（字符/`charsPerToken`，含每条消息开销）。
2. 未超过 `maxInputTokens` → 不动 draft。
3. 选择裁剪点：
   - 期望起点 = `messages.length - keepRecentMessages`；
   - 优先找**不晚于期望值且 > 0 的用户消息**；
   - 若没有，找期望值之后最近的一条用户消息（会更激进，但保证安全）。
   - 起点必须落在 user 消息上，保证不会把 assistant `tool_call` 与 `tool_result` 拆开。
4. 可选保留首条 user 消息；其余更早消息进入摘要。
5. 摘要作为 `context.budget.summary` 系统段追加；`draft.messages` 替换为「首条 user（可选）+ 裁剪点之后的尾部」。
6. 选择摘要引擎：
   - `summarizer: "extractive"`：直接生成提取式摘要；
   - `summarizer: "model"`：通过 `ctx.resolveProvider(model)` 拿到当前 Provider，把被裁剪消息摊平后请求摘要；失败、超时、空输出或超出 `maxModelCallsPerSession` 时回退提取式。
7. 发 transient 插件事件 `plugin:@once/plugin-context-budget:compacted`（dropped / before / after / engine / seq）。
8. 缓存键包含引擎：`engine + seq + 起点 + 消息数 + summaryMaxChars`；同 key 命中时复用摘要，只重建视图，不重复调用模型或发事件。已有 model 缓存时不消耗调用预算。

### 摘要内容（提取式）

- 省略的消息数与估算 tokens；
- 早期请求片段（若有）；
- 工具调用次数统计（`read_file×2` 等）；
- 最近工具结果、最近 assistant 文本片段。

### 模型摘要（M4-04）

- `createModelSummarizer(resolve, { maxInputChars, timeoutMs })` 是可替换的 `Summarizer`：输入被摊平并截断到 `modelMaxInputChars`，输出截断到 `summaryMaxChars`。
- 使用**当前 turn 的 Provider 与模型**（`context.build` 的 `model`），不单独配置摘要模型；请求 system 段 id 为 `context.budget.summarizer`，不写入会话事件。
- 组合 hook 的 `signal` 与 `timeoutMs` 中止请求；任何异常都返回 undefined，由插件回退提取式。
- 调用次数按会话记录；`maxModelCallsPerSession` 用尽后只走提取式。
- 宿主/嵌入方也可通过 `createContextBudgetPlugin({ summarize })` 注入自定义实现。

---

## 3. 语义保证

- **事件日志不变**：只修改 `ContextDraft.messages` / `system`；持久化与重放仍看到完整历史。
- **缓存按 seq**：同一持久化状态下重复构建视图不会重复摘要。
- **工具成对**：裁剪点总在 user 边界，尾部不会出现孤立 `tool_result`。
- **可移除以还原**：删除插件后下一次请求回传完整历史。
- 插件事件是 transient，不进入 durable 日志。
- **模型摘要不改变主循环记账**：摘要请求不产生 `usage` 事件，也不进会话历史；成本控制只按调用次数与输入字符，不做精确计费。

---

## 4. 测试

`plugins/context-budget/test/context-budget.test.ts`（9 个）：

- 超阈值压缩、保留首条 user、事件日志仍 12 条、compacted 事件为 transient；
- 阈值足够高时完整历史、无摘要；
- 工具调用/结果在压缩视图中成对出现，首条为 user；
- 相同 seq/裁剪点命中缓存，只发一次事件。

---

## 5. 已知限制

- token 估算按字符数粗算，不感知具体模型 tokenizer；配置阈值时应留余量。
- 摘要是提取式的，可能丢失早期细节；需要高质量摘要时启用 M4-04。
- 单轮超长工具链且没有新的 user 边界时可能无法压缩（裁剪点安全优先）。
- 不感知 Provider 的 `contextWindow`；由使用者配置 `maxInputTokens`。
- 不持久化摘要缓存；重启后首次重建。
