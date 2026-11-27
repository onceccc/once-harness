# 模块：Provider 适配层

路径：
- `packages/provider-common` —— SSE 解析与流式请求
- `packages/provider-openai` —— OpenAI Chat Completions 协议（含兼容网关）
- `packages/provider-anthropic` —— Anthropic Messages 协议
- `packages/provider-mock` —— 脚本化回放，用于无凭据测试

定位：把厂商协议的差异挡在内核之外。

---

## 1. 职责边界

Provider 只做两件事：

1. **翻译请求**：把 `ChatRequest`（归一化消息 + 工具 schema）转成厂商格式。
2. **翻译响应流**：把厂商 SSE 事件转成 `StreamEvent`。

Provider **不得**做：重试、降级、上下文裁剪、工具执行。这些都归属上层。
一旦 Provider 内部吞掉错误并重试，`AbortSignal` 的语义就会被破坏——用户按下中断后仍会收到一条新请求的结果。

---

## 2. 协议差异矩阵

| 维度 | OpenAI | Anthropic |
|---|---|---|
| 系统提示词 | 作为 `messages[0]`，role=system | 独立顶层字段 `system` |
| 工具结果位置 | 独立的 `role: 'tool'` 消息，一条对应一个结果 | 必须放在 **user** 消息的 `tool_result` 块内 |
| 角色交替 | 不强制 | **强制**，连续同角色会被拒绝 |
| 工具调用表示 | `assistant.tool_calls[]`，参数是 JSON **字符串** | `content[]` 中的 `tool_use` 块，参数是**对象** |
| 流式工具参数 | `delta.tool_calls[i].function.arguments` 增量 | `content_block_delta` 的 `input_json_delta.partial_json` 增量 |
| 结束信号 | `data: [DONE]` | `event: message_stop` |
| usage 获取 | 需显式传 `stream_options.include_usage` | `message_start` 与 `message_delta` 分别给 input/output |
| 停止原因 | `finish_reason: stop / tool_calls / length` | `stop_reason: end_turn / tool_use / max_tokens` |
| 认证 | `Authorization: Bearer` | `x-api-key` + `anthropic-version` |

---

## 3. 坑位清单

| 坑 | 触发条件 | 后果 | 规避 |
|---|---|---|---|
| 流永远切不开 | 网关用 `\r\n\r\n` 分帧 | SSE 解析卡死，界面无响应 | `parseSseStream` 先归一 `\r\n` 为 `\n` |
| token 统计恒为 0 | OpenAI 请求未加 `stream_options.include_usage` | 预算与计费判断失真 | 已在请求中固定开启 |
| 工具参数拼不完整 | 部分厂商把 `arguments` 一次性给全，部分分片给 | 解析失败或参数缺失 | 统一按「start 建槽 + delta 累加 + 结束才 parse」处理 |
| Anthropic 拒绝消息序列 | 工具结果（user）后紧跟用户追问（user） | 400 错误 | `toMessages` 中合并连续同角色 |
| 工具结果丢失 | Anthropic 侧把 `tool_result` 放进 assistant | 模型看不到结果，反复调用同名工具 | 必须 push 到 user 角色 |
| 跨请求串味 | 把 `index -> tool_use id` 映射写成模块级变量 | 并发或连续请求时 id 错乱 | 必须是 `stream()` 内的局部变量 |
| 心跳中断整轮 | 部分网关发非 JSON 的 `data:` 行 | `JSON.parse` 抛错 | 解析失败时 `continue`，不中断流 |
| 错误信息被吞 | 非 2xx 时只抛 statusText | 额度不足/模型名错误无法定位 | `openEventStream` 读取响应体并附在错误里 |

---

## 4. 故障排查顺序

模型「看不见工具结果」时，按以下顺序排查：

1. 看 `events.jsonl` 中 `tool.completed` 的 `result.content` 是否正常 —— 若为空，问题在工具层。
2. 看下一轮请求的消息序列（可在 Provider 里临时打印 payload）—— 若 `tool_result` 缺失或位置错误，问题在翻译层。
3. 若序列正确但模型仍重复调用，检查 `is_error` 标记是否让模型误判为「必须重试」。

模型「参数永远是空对象」时：

1. 确认流里是否真的出现了 `tool_use_delta` / `input_json_delta`。
2. 若没有，是厂商未按预期流式输出，检查是否漏了 `stream: true`。
3. `index -> id` 映射若缺失，delta 会被丢弃（`if (id)` 判断直接跳过）。

---

## 5. 新增 Provider 检查清单

1. 在 `packages/provider-<name>` 实现 `Provider`，`id` 用于日志区分。
2. 请求侧：完成 system、工具 schema、历史消息三者的格式转换。
3. 响应侧：至少支持 `text_delta`、`tool_use_start`、`tool_use_delta`、`usage`、`done`。
4. **必须**把 `request.signal` 透传给 `fetch`，否则中断失效。
5. 在 `apps/cli` 的 `createProvider` 增加分支与环境变量约定。
6. 在 `tsconfig.json` 与 `apps/cli/package.json` 补充路径与依赖。
7. 在本文件第 2、3 节补一行。
8. 用 `MockProvider` 的同类场景做对照测试，不要只靠人工点一次。

---

## 6. 验证状态与当前限制

### 6.1 已验证（本地假服务器）

两个适配器都通过 `node:http` 起本地 stub 服务，按真实协议格式回放 SSE，验证了：

| 验证项 | OpenAI | Anthropic |
|---|---|---|
| SSE 逐字段解析 | 是 | 是 |
| CRLF 分帧 | 是 | 是（共用解析器覆盖） |
| 工具参数增量拼接还原 | 是 | 是（含 index → id 映射） |
| `usage` 提取 | 是 | 是 |
| `stopReason` 映射 | 是 | 是 |
| 请求体消息结构 | 是 | 是 |
| `tool_result` 位置正确 | 是 | 是（必须在 user 内） |
| 连续同角色合并 | 不适用 | 是 |
| 非 2xx 错误体透传 | 是 | 是 |

运行方式：`npm test`（`packages/provider-*/test/*.test.ts`）。

### 6.2 未验证

- **真实请求**：本机未配置 API Key，从未向真实端点发出过调用。
  已知未覆盖的风险：真实模型的工具调用参数可能是「先空字符串后补全」、可能返回非标准字段、可能因限流返回 429 并带 `retry-after`。
  首次接入时先用最小任务（单个 `read_file`）跑通，再进完整闭环。

### 6.3 已知缺口

- 无自动重试：网络抖动直接抛 `turn.failed`。重试应在上层策略实现，不在 Provider 内做。
- 超时只覆盖首字节：`openEventStream` 默认 60s 内未拿到响应头即抛错；但流一旦建立，
  若厂商中途停止发送（连接未断开），当前不会超时。需要时应在消费端加空闲检测。
