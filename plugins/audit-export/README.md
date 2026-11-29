# @once/plugin-audit-export

审计导出插件：把宿主事件写入本地 JSONL，默认关闭，不做任何网络请求。

## 用途

订阅宿主事件流，按 UTC 日期追加到本地文件，用于回答「哪个会话调用了哪些工具、是否被拒绝、turn 如何结束」：

```text
<dir>/events-YYYY-MM-DD.jsonl
```

默认 `dir` 相对插件 dataDir，即 `~/.once/plugins/@once/plugin-audit-export/audit/`。

- `redacted` 模式：写完整事件，但字段名（`apiKey`、`token`、`secret` 等）与常见凭据形态（Bearer、`sk-`、私钥块等）替换为 `[redacted]`。
- `metadata` 模式：只写事件类型、工具名、决策与计数，不写消息与工具输出。
- 默认只导出 durable 事件；需要流式增量时显式开启 `includeTransient`。
- 写入串行排队，失败只告警一次，不阻塞主循环；dispose 时等待队列清空。

## 配置

```json
{
  "plugins": ["@once/plugin-audit-export"],
  "pluginsConfig": {
    "@once/plugin-audit-export": {
      "enabled": true,
      "mode": "redacted",
      "includeTransient": false
    }
  }
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `false` | 未显式开启时不写任何文件 |
| `mode` | `"redacted"` | `redacted` 或 `metadata` |
| `dir` | `"audit"` | 输出目录；相对路径按插件 dataDir 解析，允许绝对路径 |
| `includeTransient` | `false` | 是否导出流式增量等 transient 事件 |
| `redactPatterns` | `true` | 是否额外按凭据形态替换字符串 |

## 注册能力

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| Event | 全部宿主事件 | 只订阅并写文件，不注册工具、Provider 或命令 |

## 权限与风险

- 审计文件是**敏感数据**：目录权限 0700、文件权限 0600，但仍可能包含代码、路径与用户输入。
- 脱敏是启发式的，可能漏掉自定义密钥格式；高敏环境请使用 `metadata` 模式。
- 不做轮转、压缩、加密或上传；长期开启需要自行清理磁盘。
- 写文件失败不会影响当前 turn，但可能让审计出现缺口。
- 默认关闭，启用前请确认事件内容与保留策略符合你的要求。
