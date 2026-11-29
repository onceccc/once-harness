# @once/plugin-provider-openai

OpenAI 兼容 Provider：支持 OpenAI Chat Completions 及 DeepSeek 等兼容网关。

## 用途

注册 Provider `openai`，把内核请求转换为 Chat Completions 请求，并处理流式响应：

- 流式文本与推理增量（兼容 `reasoning_content`）。
- `tool_calls` 增量组装、结束原因映射。
- `usage`（`prompt_tokens` / `completion_tokens`）与 `includeUsage` 开关。
- 取消信号中止请求；HTTP 错误读取为结构化消息。

默认模型：`gpt-4.1`、`gpt-4o`。模型在配置里写成 `openai/<modelId>`。

## 配置

```json
{
  "model": "openai/deepseek-chat",
  "pluginsConfig": {
    "@once/plugin-provider-openai": {
      "apiKey": "${keychain:DEEPSEEK_API_KEY}",
      "baseUrl": "https://api.deepseek.com",
      "includeUsage": false
    }
  }
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `apiKey` | 环境变量 `OPENAI_API_KEY` | 推荐用 `${keychain:...}` / `${env:...}` 占位符 |
| `baseUrl` | `https://api.openai.com/v1` | 兼容网关地址；请求发往 `<baseUrl>/chat/completions` |
| `maxTokens` | `8192` | 单次回复输出上限 |
| `includeUsage` | `true` | 部分网关不支持 `stream_options.include_usage`，可关闭 |
| `models` | `gpt-4.1`、`gpt-4o` | 覆盖模型目录 |

DeepSeek 示例：`baseUrl` 用 `https://api.deepseek.com`，模型写 `openai/deepseek-chat`，通常需要 `includeUsage: false`。

## 注册能力

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| Provider | `openai` | OpenAI 兼容 Chat Completions，支持流式文本、工具与 usage |

不注册工具、命令或存储。

## 权限与风险

- 需要访问 `baseUrl` 的网络；会话内容、系统提示与工具 schema 会发送给该服务。
- `apiKey` 只用于 `Authorization: Bearer`，不写入会话事件或日志；配置里只放占位符。
- 兼容网关是信任边界：指向非官方地址时，key 与对话内容都会交给对方。
- 不读写本地文件；推理内容与 usage 会随内核事件进入会话。
