# 审计导出插件（`@once/plugin-audit-export`）

把宿主事件写入本地 JSONL，导出前脱敏；**默认关闭**，不发起任何网络请求。

- 源码：`plugins/audit-export/src`
- 公开入口：`@once/plugin-audit-export`
- 体量预算：≤ 800 行（当前约 230 行）
- 状态：**M4-05 已实现**；不在默认发行版插件集里，需要手动启用

---

## 1. 定位

- 审计/排障用途：记录谁在什么会话里请求了哪些工具、是否被拒绝、turn 如何结束。
- 只订阅事件（`ctx.subscribe`），不注册工具 / Provider / 钩子，不改变内核行为。
- 默认 `enabled: false`：即使插件被装载，没有显式开启也不会创建目录或写文件。
- 没有远端遥测：需要外部系统时，消费 JSONL 即可；插件本身不做 HTTP。

---

## 2. 配置

```json
{
  "plugins": [
    "@once/plugin-audit-export"
  ],
  "pluginsConfig": {
    "@once/plugin-audit-export": {
      "enabled": true,
      "mode": "redacted",
      "dir": "audit",
      "includeTransient": false,
      "redactPatterns": true
    }
  }
}
```

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `false` | 必须显式为 `true` 才写文件 |
| `mode` | `redacted` | `redacted` 写完整事件（脱敏后）；`metadata` 只写类型/计数/决策 |
| `dir` | `audit` | 相对路径按插件 dataDir（`<dataDir>/plugins/@once/plugin-audit-export`）解析；绝对路径原样使用 |
| `includeTransient` | `false` | 是否包含 `text.delta` / `reasoning.delta` 等流式事件 |
| `redactPatterns` | `true` | 是否额外按凭据形态替换字符串内容 |

非法值回退默认；`enabled` 只接受布尔 `true`。

---

## 3. 输出

- 文件按事件时间（UTC）分日：`events-YYYY-MM-DD.jsonl`，每行一个 JSON 对象。
- `redacted` 模式：事件信封 + 事件字段，例如
  `{"seq":3,"at":1700000000003,"sessionId":"s-1","type":"tool.decided","durable":true,"name":"shell","decision":"ask","source":"hook"}`。
- `metadata` 模式：只保留 `at` / `seq` / `sessionId` / `turnId` / `type` / `durable`，以及少量非内容字段：
  - `tool.requested` → `name`
  - `tool.decided` → `name` / `decision`
  - `tool.completed` → `name` / `isError` / `chars`
  - `turn.finished` → `reason` / `usage`
  - `message.committed` → `role` / `blocks`
- 不写消息正文、工具参数与工具输出（metadata 模式），适合轻量遥测与统计。

---

## 4. 脱敏

两层，默认都开启：

1. **字段名**：归一化后命中 `token` / `secret` / `password` / `credential(s)` / `authorization` / `apiKey` / `accessKey` / `privateKey` 等直接替换为 `[redacted]`；`maxInputTokens`、`maxOutputTokens` 这类普通字段不受影响。
2. **字符串形态**：私钥块、`Bearer <token>`、`sk-` / `pk-` / `rk-` 前缀 token、GitHub token、`AKIA...` 直接替换。

注意：

- 形态匹配是启发式，可能误伤代码片段里的相似字符串；需要原始内容时显式关闭 `redactPatterns`（不建议）。
- 未包含的敏感信息（例如工具输出里自定义格式的密钥）仍会落盘；审计文件本身按敏感数据管理。

---

## 5. 生命周期与失败处理

- `subscribe` 回调只把事件放进串行队列，同步返回，不阻塞主循环。
- 写入串行化为单个 Promise 链；`onDispose` 等待队列清空，插件 drain 不会丢最后几条事件。
- 写失败（目录不可写、磁盘满）只 `warn` 一次，后续事件继续尝试；不会向内核抛错。
- 文件以 `mkdir 0700` / `appendFile 0600` 创建（Windows 上 mode 不生效）。

---

## 6. 测试

`plugins/audit-export/test/audit.test.ts`（6 个）：

- 字段名与凭据形态脱敏，普通字段保留；
- 配置默认关闭、非法值回退；
- 未启用时不创建目录；
- redacted 模式导出 durable 事件、默认不导出 transient、`includeTransient` 可开启；
- metadata 模式不含输入/输出内容；
- 写入失败只告警一次且不阻塞关闭。

官方插件一致性测试（`packages/plugin-sdk/test/official-plugins.test.ts`）包含本插件。

---

## 7. 已知限制

- 不做轮转/压缩/加密；按日分文件，长期使用需自行清理。
- 不提供查询/检索接口，用 `grep`/`jq` 等外部工具消费。
- 形态脱敏是同步正则，超长工具输出会增加一些 CPU；这是审计导出的固有成本。
- 不含远端遥测与上传；如需集中采集，应在外部读取 JSONL 后自行处理。
