# 上下文预算插件（`@once/plugin-context-budget`）

长会话超过阈值时，把较早消息替换为提取式摘要；**只改本轮请求视图，不改写事件日志**。

- 源码：`plugins/context-budget/src`
- 公开入口：`@once/plugin-context-budget`
- 体量预算：≤ 800 行（当前 227 行）
- 状态：**M1-08 已实现**；默认发行版按需启用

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
      "charsPerToken": 4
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
6. 发 transient 插件事件 `plugin:@once/plugin-context-budget:compacted`（dropped / before / after / seq）。
7. 用 `seq + 起点 + 消息数 + summaryMaxChars` 作为缓存键；命中时复用摘要，只重建视图，不重复发事件。

### 摘要内容（提取式）

- 省略的消息数与估算 tokens；
- 早期请求片段（若有）；
- 工具调用次数统计（`read_file×2` 等）；
- 最近工具结果、最近 assistant 文本片段。

不调用模型；`ModelSummarizer` 是 M4-04。

---

## 3. 语义保证

- **事件日志不变**：只修改 `ContextDraft.messages` / `system`；持久化与重放仍看到完整历史。
- **缓存按 seq**：同一持久化状态下重复构建视图不会重复摘要。
- **工具成对**：裁剪点总在 user 边界，尾部不会出现孤立 `tool_result`。
- **可移除以还原**：删除插件后下一次请求回传完整历史。
- 插件事件是 transient，不进入 durable 日志。

---

## 4. 测试

`plugins/context-budget/test/context-budget.test.ts`（4 个）：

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
