# @once/plugin-mcp-bridge

MCP Bridge：连接 stdio MCP Server，把它的工具注册成普通宿主工具。

## 用途

插件 setup 时启动一个 stdio MCP Server，完成 `initialize` 与 `tools/list`，然后把每个 MCP 工具注册到内核：

- 工具名、描述与 `inputSchema` 原样使用 MCP Server 的声明。
- `readOnlyHint: true` 映射为只读、低风险；`destructiveHint: true` 映射为破坏性、高风险；其余为中风险。
- 调用时转发 `tools/call`，返回内容块转换为内核 ToolResult。
- MCP 工具与内置工具走同一套 schema 校验、策略、审批、超时与审计，没有旁路。

## 配置

```json
{
  "plugins": ["@once/plugin-mcp-bridge"],
  "pluginsConfig": {
    "@once/plugin-mcp-bridge": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me/project"],
      "timeoutMs": 30000
    }
  }
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `command` | 必填 | 要启动的可执行文件；不会经过 shell 解析 |
| `args` | `[]` | 参数数组 |
| `env` | 无 | 追加/覆盖的环境变量 |
| `cwd` | 无 | 子进程工作目录 |
| `timeoutMs` | `30000` | 初始化、`tools/list` 与每次 `tools/call` 的超时 |

## 注册能力

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| Tool | MCP Server 声明的工具名 | 原样注册，名称冲突会导致插件装载失败 |

不注册 Provider、命令或存储。连接在插件 dispose 时关闭并终止子进程。

## 权限与风险

- **会启动任意本地进程**，该进程拥有完整文件与网络权限；只配置可信的 MCP Server。
- 子进程继承宿主的完整环境变量（包括可能存在的 API key），再叠加配置中的 `env`；不要把桥接到不可信进程。
- 工具是否放行仍由策略与审批决定；MCP 的 `readOnlyHint` 只是声明，插件无法验证其真实性。
- MCP 工具名直接占用全局命名空间；与内置工具重名会导致注册冲突。
- 插件崩溃或超时会终止整棵子进程树；不做自动重启。
