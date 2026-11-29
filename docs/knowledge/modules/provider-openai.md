# OpenAI 兼容 Provider（`@once/plugin-provider-openai`）

对接 OpenAI Chat Completions 兼容协议（含本地模型网关），把流式 chunk 翻译成内核 ProviderEvent。

- 源码：`plugins/provider-openai/src`
- 公开入口：`@once/plugin-provider-openai`
- 体量预算：≤ 800 行（当前 392 行）
- 状态：**M1-03 已实现**；真实 API 实跑需要 `OPENAI_API_KEY`（录制夹具已覆盖协议）

---

## 1. 配置

```json
{
  "model": "openai/gpt-4.1",
  "pluginsConfig": {
    "@once/plugin-provider-openai": {
      "apiKey": "${env:OPENAI_API_KEY}",
      "baseUrl": "http://localhost:11434/v1",
      "maxTokens": 8192
    }
  }
}
```

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `apiKey` | `OPENAI_API_KEY` | 本地网关也需要占位 key；缺失时立即报错 |
| `baseUrl` | `https://api.openai.com/v1` | 需包含 `/v1`（或网关对应前缀） |
| `maxTokens` | 8192 | `max_tokens` |
| `models` | 内置 gpt-4.1 / gpt-4o | `listModels()` 可覆盖 |
| `headers` | — | 额外请求头（工厂参数） |
| `includeUsage` | true | 是否发送 `stream_options.include_usage`；部分网关不支持时置 false |

Provider id 为 `openai`，模型解析使用 `openai/<modelId>`。`isConfigured()` 在配置或环境变量提供 `apiKey` 时为 true；桌面 `models.list` 用它标记「已装载但未配置」。`models` 配置项也用于桌面兼容网关引导写入自定义模型 id。

### DeepSeek（OpenAI 兼容）

DeepSeek 可直接复用本 Provider：

```json
{
  "model": "openai/deepseek-chat",
  "pluginsConfig": {
    "@once/plugin-provider-openai": {
      "apiKey": "${env:DEEPSEEK_API_KEY}",
      "baseUrl": "https://api.deepseek.com",
      "includeUsage": false
    }
  }
}
```

- 默认模型 `deepseek-chat` 支持工具调用；`deepseek-reasoner` 会通过 `reasoning_content` 映射为推理增量（工具支持随官方版本变化）。模型 id 以 `GET /models` 返回为准，例如 `deepseek-flash`。
- `baseUrl` 不含 `/v1`；Provider 会追加 `/chat/completions`。
- **不要填 `https://api.deepseek.com/anthropic`**：那是 Anthropic 兼容端点，只适用于 Anthropic Provider；本 Provider 会追加 `/chat/completions` 并得到 404。桌面引导会直接拒绝这个地址。
- 如网关支持 usage，可去掉 `includeUsage: false`。

真实模型验收：

```bash
DEEPSEEK_API_KEY=... npm run smoke:real -- --provider deepseek
```

---

## 2. 请求翻译

| 内核 | OpenAI |
| --- | --- |
| `PromptSection[]` | 单条 `system` 消息，文本以空行连接；cache 提示忽略 |
| user 文本 | user 消息 |
| assistant 文本 + tool_call | assistant 消息；`content` 为文本或 null，`tool_calls[].function.arguments` 为 JSON 字符串 |
| tool `tool_result` | `{role:'tool', tool_call_id, content}`；OpenAI 无 `is_error` 字段 |
| `ToolSpec[]` | `tools: [{type:'function', function:{name, description, parameters}}]` |

- 推理块不写回（OpenAI 兼容协议没有通用 thinking 字段）。
- 请求包含 `stream: true` 与 `stream_options: {include_usage: true}`。
- 模型若要求 `max_completion_tokens` 而非 `max_tokens`，需要网关适配或用自定义 Provider（M4 评估）。

---

## 3. 流式映射

| chunk 字段 | ProviderEvent |
| --- | --- |
| `delta.content` | `text`（block index 1） |
| `delta.reasoning_content` / `delta.reasoning` | `reasoning`（index 0） |
| `delta.tool_calls[i]` 的 id/name | `tool_call_start`（index `2 + i`） |
| `delta.tool_calls[i].function.arguments` | `tool_call_delta` |
| `choice.finish_reason` | 记录 → `finish`（tool_calls / length / stop） |
| `usage` | `usage`（prompt/completion/total，cached_tokens → cacheRead） |
| `data: [DONE]` | 结束循环 |

- 工具调用起始块可能只有 id 或只有 name；Provider 在首次拿到任一字段时发 start，参数分片随后发送。
- 文本与工具调用的 index 固定分离（0 reasoning / 1 text / 2+ tools），避免内核按 index 组装时类型冲突。
- 非 2xx：读取 `{error:{type,message}}`，抛 `OpenAI API <status>: ...`，不含 key。
- 流在 `finish_reason` 前结束 → 抛错；取消向 fetch 传播 AbortError。

---

## 4. 测试

`plugins/provider-openai/test/openai.test.ts`（8 个，录制 SSE + mock fetch）：

- 文本流、usage、stop、请求头/URL/body、跨 chunk；
- 工具调用分片、index 映射、`tool_calls`；
- `reasoning_content`、`length`；
- 请求翻译（system 合并、assistant tool_calls、tool role、tools）；
- 429 错误映射且不泄露 key；
- abort；
- 缺少 key 与插件注册；
- `includeUsage=false` 省略 `stream_options`。

---

## 5. 已知限制

- 只取第一个 choice；多候选/并行选择不在 v1。
- 不支持图像/音频输入、结构化输出（response_format）、OpenAI Responses API。
- `max_tokens` 命名按 Chat Completions 传统字段；新模型需网关或后续适配。
- 不实现重试/超时；由内核 turn 限制承担。
- 工具错误只通过 content 文本表达（协议无 is_error）。
