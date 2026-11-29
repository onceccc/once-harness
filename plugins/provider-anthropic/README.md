# @once/plugin-provider-anthropic

Anthropic Messages API Provider：为宿主提供 Claude 模型的流式对话能力。

## 用途

注册 Provider `anthropic`，把内核的 `ChatRequest` 转换为 Anthropic Messages API 请求，并把 SSE 转成内核事件：

- 流式文本与推理增量。
- 工具调用参数增量与结束块。
- `usage`（输入/输出 token）与 `stop` / `tool_calls` / `length` 终止原因。
- 取消信号会中止 HTTP 请求并返回结构化 abort 错误。

默认模型：`claude-sonnet-5-5`、`claude-opus-5-5`、`claude-haiku-5-5`、`claude-fable-5-2`。模型在配置里写成 `anthropic/<modelId>`。

## 配置

```json
{
  "model": "anthropic/claude-sonnet-5-5",
  "pluginsConfig": {
    "@once/plugin-provider-anthropic": {
      "apiKey": "${keychain:ANTHROPIC_API_KEY}",
      "baseUrl": "https://api.anthropic.com",
      "maxTokens": 8192
    }
  }
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `apiKey` | 环境变量 `ANTHROPIC_API_KEY` | 推荐用 `${keychain:...}` 或 `${env:...}` 占位符 |
| `baseUrl` | `https://api.anthropic.com` | 兼容网关地址，末尾斜杠会被去掉 |
| `maxTokens` | `8192` | 单次回复的输出 token 上限 |
| `models` | 内置四个 Claude 模型 | 覆盖模型目录（`id` / `contextWindow` / `maxOutputTokens` / 能力位） |

## 注册能力

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| Provider | `anthropic` | Claude Messages API，支持流式文本、推理与工具调用 |

不注册工具、命令或存储。

## 权限与风险

- 需要访问 `baseUrl` 的网络；会话消息、系统提示与工具 schema 都会发送给该服务。
- `apiKey` 只用于请求头，不写入会话事件或日志；配置里请使用 `${keychain:...}` / `${env:...}`，不要写明文。
- 把 `baseUrl` 指向第三方网关，等于把 API key 与对话内容交给该网关，请自行确认可信度。
- 不读写本地文件；`usage` 会随内核事件记录，供上下文与费用估算使用。
