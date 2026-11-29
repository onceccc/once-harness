# @once/plugin-context-budget

上下文预算插件：长会话超过 token 预算时，把较早消息替换为摘要，只改视图，不改事件日志。

## 用途

订阅 `context.build`，在每次模型请求前估算上下文 token 数：

- 超过 `maxInputTokens` 时，保留最近 `keepRecentMessages` 条消息（默认保留第一条用户消息），把更早的消息压缩为一段摘要。
- 默认使用**提取式摘要**，不调用模型；配置 `summarizer: "model"` 时改用当前 Provider 生成摘要，失败或超时自动回退。
- 压缩结果按 `seq` 与裁剪点缓存；插件重载或宿主重启后重新生成。
- 压缩发生时发出 transient 事件 `plugin:@once/plugin-context-budget:compacted`，包含丢弃条数与估算前后 token。

durable 事件日志与 `session` 快照不受影响，恢复会话时仍能看到完整历史。

## 配置

```json
{
  "pluginsConfig": {
    "@once/plugin-context-budget": {
      "maxInputTokens": 60000,
      "keepRecentMessages": 8,
      "summarizer": "model",
      "modelMaxInputChars": 8000
    }
  }
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 关闭后不压缩 |
| `maxInputTokens` | `100000` | 触发压缩的估算阈值 |
| `keepRecentMessages` | `8` | 保留的最近消息条数 |
| `keepFirstUser` | `true` | 始终保留第一条用户消息 |
| `summaryMaxChars` | `2000` | 摘要最大字符数 |
| `charsPerToken` | `4` | 粗略 token 估算比例 |
| `summarizer` | `"extractive"` | `extractive` 或 `model` |
| `modelMaxInputChars` | `8000` | model 模式传给摘要模型的输入上限 |
| `modelTimeoutMs` | `15000` | 摘要模型超时 |
| `maxModelCallsPerSession` | `10` | 每会话最多模型摘要次数 |

## 注册能力

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| Hook | `context.build` | 压缩上下文视图 |
| Event | `plugin:@once/plugin-context-budget:compacted` | transient，报告压缩结果 |

不注册工具、Provider 或命令。

## 权限与风险

- 压缩是有损的：被摘要的细节不会再发送给模型，重要信息应保留在最近消息或系统提示中。
- `summarizer: "model"` 会产生额外模型请求（延迟与费用），并受每会话调用次数与超时限制。
- token 估算基于字符比例，不是精确 tokenizer；阈值应留有余量。
- 只改内存视图，不写文件、不访问网络；模型摘要经当前 Provider，因此会话内容会按 Provider 的边界发送。
