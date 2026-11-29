# Anthropic Provider（`@once/plugin-provider-anthropic`）

把 Anthropic Messages API 的 SSE 流翻译成内核 ProviderEvent：文本、推理、工具调用增量、usage、abort。

- 源码：`plugins/provider-anthropic/src`
- 公开入口：`@once/plugin-provider-anthropic`
- 体量预算：≤ 800 行（当前 388 行）
- 状态：**M1-02 已实现**；真实 API 实跑需要 `ANTHROPIC_API_KEY`（录制夹具已覆盖协议）

---

## 1. 配置

```json
{
  "model": "anthropic/claude-sonnet-5-5",
  "pluginsConfig": {
    "@once/plugin-provider-anthropic": {
      "apiKey": "${env:ANTHROPIC_API_KEY}",
      "baseUrl": "https://api.anthropic.com",
      "maxTokens": 8192
    }
  }
}
```

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `apiKey` | `ANTHROPIC_API_KEY` 环境变量 | 缺失时 `stream` 立即报错；不写日志 |
| `baseUrl` | `https://api.anthropic.com` | 代理/网关可覆盖 |
| `maxTokens` | 8192 | 请求的 `max_tokens` |
| `models` | 内置 Claude 5 列表 | `listModels()` 返回值，可覆盖 |
| `headers` | — | 额外请求头（仅工厂参数，不来自 JSON 配置） |

Provider id 为 `anthropic`，模型解析使用 `anthropic/<modelId>`。`isConfigured()` 在配置或环境变量提供 `apiKey` 时为 true；桌面 `models.list` 用它标记「已装载但未配置」。

---

## 2. 请求翻译

| 内核 | Anthropic |
| --- | --- |
| `PromptSection[]` | `system: [{type:'text', text, cache_control}]`；`cache: true` → ephemeral |
| user 文本 | user `text` 块 |
| assistant 文本 | assistant `text` 块 |
| assistant `tool_call` | assistant `tool_use`（`input` 非对象时降级为 `{}`） |
| tool `tool_result` | user `tool_result`，带 `tool_use_id` / `is_error` |
| `ToolSpec[]` | `tools: [{name, description, input_schema}]` |

- 连续同 role 消息合并为一条；空内容消息跳过。
- 推理块（`reasoning`）不写回请求：Anthropic 需要 thinking 签名，内核 v1 不持久化签名。当前多轮对话会丢失推理块，只影响推理模型的缓存/语义，不影响工具闭环。
- 工具结果总是放在 user 角色，符合 Anthropic 要求。

---

## 3. SSE 映射

| Anthropic 事件 | ProviderEvent |
| --- | --- |
| `message_start` | 记录 usage（input / cache read / cache write） |
| `content_block_start` text | 初始 text 非空时发 `text` |
| `content_block_start` tool_use | `tool_call_start`（index/id/name） |
| `content_block_delta` text_delta | `text` |
| `content_block_delta` thinking_delta | `reasoning` |
| `content_block_delta` input_json_delta | `tool_call_delta` |
| `message_delta` | 合并 output usage；记录 stop_reason |
| `message_stop` | 先发最终 `usage`，再发 `finish` |
| `error` | 抛出带 message 的错误 |

结束原因：`tool_use → tool_calls`、`max_tokens → length`、其余 `stop`。

- SSE 解析独立于传输：支持 `\r\n`、跨 chunk 半行、注释行、多行 data。
- HTTP 非 2xx：读取 `{error:{type,message}}`，抛出 `Anthropic API <status>: <type>: <message>`；不含 API key。
- `AbortSignal` 直接传给 fetch；取消时抛 `AbortError`。
- 流在 `message_stop` 前结束 → 抛错（turn 标记 error，历史保留）。

---

## 4. 测试

`plugins/provider-anthropic/test/anthropic.test.ts`（8 个，录制 SSE 夹具 + mock fetch）：

- 文本流、跨 chunk 解析、usage、stop 原因、请求头/URL/body；
- 工具调用增量与 `tool_calls` 结束原因；
- thinking → reasoning、`length` 结束；
- 请求翻译（system cache、assistant tool_use、tool_result、tools）；
- HTTP 401 错误映射且不泄露 key；
- abort 传播；
- 缺少 key；
- 插件注册 provider。

测试不访问网络；真实 API 调用需要用户提供密钥。

---

## 5. 已知限制

- 不实现重试、退避、超时（内核/宿主不重试；超时由 turn/tool 限制承担）。
- 推理块不写回、不保留签名；多模态输入未实现（v1 仅文本）。
- 不做 Anthropic prompt caching 的自动断点计算，只按 `PromptSection.cache` 标注。
- `max_tokens` 固定配置，不按模型上下文自动推导。
- 错误分类只有字符串前缀；结构化错误码留给 M2 协议层。
