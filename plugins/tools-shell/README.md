# @once/plugin-tools-shell

Shell 工具插件：让 Agent 在会话工作目录内执行命令，并把输出带回对话。

## 用途

注册 `shell` 工具，用于运行构建、测试、git 等命令。插件按平台自动探测 shell（macOS/Linux 使用 `sh`/`bash`，Windows 使用 PowerShell 或 `cmd`），捕获 UTF-8 输出；超时或取消时终止整棵进程树，避免遗留子进程。

- 命令在会话工作目录或其子目录中执行；`cwd` 参数不能逃逸出工作目录。
- 单次调用可指定 `timeout_ms`，实际值被夹取在 1ms 与 `maxTimeoutMs` 之间。
- stdout 与 stderr 合并计数，超过 `maxOutputChars` 后截断并标注。
- 退出码随输出一并返回，非零退出码不会让工具崩溃，而是结构化上报。

## 配置

```json
{
  "pluginsConfig": {
    "@once/plugin-tools-shell": {
      "timeoutMs": 120000,
      "maxTimeoutMs": 600000,
      "maxOutputChars": 100000
    }
  }
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `timeoutMs` | `120000` | 未指定 `timeout_ms` 时的默认超时 |
| `maxTimeoutMs` | `600000` | 单次调用允许的最大超时 |
| `maxOutputChars` | `100000` | stdout + stderr 合计字符上限 |

## 注册能力

| 类型 | 名称 | 读写 | 风险 | 说明 |
| --- | --- | --- | --- | --- |
| Tool | `shell` | 写入 | high | 执行任意 shell 命令，超时/取消终止进程树 |

## 权限与风险

- **能执行任意命令**，拥有宿主进程的全部权限；这是风险最高的默认工具，必须配合策略与审批使用。
- 默认策略会把它当作写操作要求审批；标记为高危的破坏性命令（如格式化磁盘、递归删除根目录）会被直接拒绝。
- `cwd` 仅做工作目录约束，不是操作系统级沙箱；命令仍可访问用户有权限的其它路径与网络。
- 不读取或注入密钥；环境变量沿用宿主进程。
- 超时与取消会调用平台层 `killTree`，Windows 与 Unix 均覆盖。
