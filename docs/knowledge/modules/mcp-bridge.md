# MCP Bridge（`@once/plugin-mcp-bridge`）

通过 stdio JSON-RPC 连接 MCP Server，在 setup 内发现工具并注册为普通 Tool。模型调用仍经过内核的 schema 校验、权限、审批、超时、截断与审计；MCP 不是权限旁路。

- 源码：`plugins/mcp-bridge/src`
- 插件 id：`@once/plugin-mcp-bridge`
- 体量预算：≤ 800 行（当前 371 行）
- 依赖：`@once/plugin-sdk`、`@once/platform`
- 平台：macOS / Windows（子进程清理走 `killTree`）
- 状态：**M2-08 已实现**

---

## 1. 配置

```json
{
  "pluginsConfig": {
    "@once/plugin-mcp-bridge": {
      "command": "node",
      "args": ["./mcp/server.mjs"],
      "env": { "TOKEN": "${env:MCP_TOKEN}" },
      "cwd": "/work/project",
      "timeoutMs": 30000
    }
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `command` | 必填；直接 spawn 的可执行文件，不经过 shell |
| `args` | 字符串数组 |
| `env` | 追加到宿主环境变量；值必须是字符串 |
| `cwd` | 子进程工作目录 |
| `timeoutMs` | 单次 initialize / tools/list / tools/call 超时，默认 30s |

setup 总时长受宿主 `pluginsConfig.<id>.setupTimeoutMs` 约束；MCP Server 启动慢时应显式调大。

---

## 2. 启动与发现

```text
spawn(command, args, { stdio: pipe, shell: false })
  → initialize { protocolVersion: '2024-11-05', capabilities: {}, clientInfo }
  → notifications/initialized
  → tools/list
  → 为每个 tool 调用 ctx.registerTool
```

- 协议帧：stdout 按换行分隔 JSON；stderr 只写入调试日志。
- 工具 `name` 原样注册；与内置工具或其它插件冲突时整个插件失败（宿主冲突语义）。
- `inputSchema` 直接作为内核 `JsonSchema` 使用；内核只校验声明的子集，未知关键字忽略。
- MCP `annotations.readOnlyHint` → `readOnly`；`destructiveHint` → `destructive` + `risk: high`；否则 `risk: low/medium`。审批仍由策略插件决定。
- 服务端发起的请求当前一律回 `-32601`，避免挂起；v1 不实现 sampling / roots。

---

## 3. 调用与结果

```text
Tool.execute(input)
  → tools/call { name, arguments: input }
  → content[] → 文本拼接；image/audio 用 [type] 占位；resource 用 JSON
  → isError 透传为 ToolResult.isError
```

- JSON-RPC error 转成抛错，由 dispatch 归一化为 `[tool_error]`。
- `toolCtx.signal` 触发时发送 `notifications/cancelled` 并拒绝本地请求；内核按 aborted 处理。
- 结果仍走 `maxToolOutputChars` 截断；MCP 工具与内置工具走同一事件与审计路径。

---

## 4. 生命周期

- `ctx.onDispose` 注册 `rpc.close()`：拒绝所有 pending、关闭 stdin、`killTree(pid)`、最多等待 2s。
- `plugin.reload` = 旧实例 dispose + 新 setup：新进程重新 initialize/tools/list，旧进程被清理。
- 子进程异常退出：所有 pending 请求拒绝，工具调用返回错误；下一个 turn 不会复用坏连接（需要 reload）。
- MCP Server 不是安全沙箱，只隔离崩溃与协议边界；不可信能力仍需审批。

---

## 5. 测试

`plugins/mcp-bridge/test/mcp.test.ts`：

| 覆盖 |
| --- |
| initialize / tools/list / tools/call 闭环 |
| readonly / destructive 注解与 risk 映射 |
| 文本、图片、resource 与 isError 结果映射 |
| 卸载关闭 stdin + killTree，子进程退出 |
| reload 重新 spawn，旧 pid 不再存活 |
| Host dispatch 下 MCP 工具触发审批并回灌结果 |
| 缺少 command 时 setup 失败 |
