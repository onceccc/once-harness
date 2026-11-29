# Shell 工具插件（`@once/plugin-tools-shell`）

提供 `shell` 工具：自动探测 shell，执行命令并捕获 UTF-8 输出；超时/取消时终止整棵进程树。

- 源码：`plugins/tools-shell/src`
- 公开入口：`@once/plugin-tools-shell`
- 体量预算：≤ 800 行（当前 279 行）
- 状态：**M1-05 已实现**；默认发行版集成在 M1-12
- 风险标注：`readOnly: false`、`risk: 'high'`，由策略插件决定 ask/deny

---

## 1. 配置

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

| 键 | 默认 | 说明 |
| --- | ---: | --- |
| `timeoutMs` | 120,000 | 未指定 `timeout_ms` 时的默认超时 |
| `maxTimeoutMs` | 600,000 | 调用参数可请求的上限 |
| `maxOutputChars` | 100,000 | stdout 与 stderr **合计**的截断上限 |

非法值回退默认；调用参数只能收紧，不能超过 `maxTimeoutMs`。

---

## 2. 执行链路

```text
detectShell()
  → buildShellInvocation(shell, command)   // argv + Windows UTF-8 前缀
  → spawn(shell, args, {
       cwd, env: utf8Env(),
       windowsHide: true,
       detached: platform !== 'win32',     // Unix 进程组，供 killTree
     })
  → 捕获 stdout/stderr（各自上限）
  → close: exit code + signal → ToolResult
```

- macOS/Linux：`zsh -lc` / `bash` / `sh`，继承 UTF-8 locale。
- Windows：`pwsh -NoProfile -Command` → `powershell` → `cmd`；`cmd` 先 `chcp 65001`，PowerShell 设置 `[Console]::OutputEncoding`。
- `cwd` 只能指向会话工作目录内的子目录；词法 + realpath 检查，拒绝 `..` 与符号链接逃逸。
- 继承当前进程环境（`utf8Env` 只补编码变量）；**命令与输出可能包含机密，工具结果会进入 durable 事件**，插件/使用者需自行脱敏。

### PowerShell 退出码

PowerShell 的 `-Command` 默认不总是把原生命令退出码作为进程退出码。工具会在命令后追加：

```powershell
$onceOk = $?
$onceCode = $LASTEXITCODE
if ($null -ne $onceCode -and $onceCode -ne 0) { exit $onceCode }
if (-not $onceOk) { exit 1 }
exit 0
```

因此：原生命令非零 → 原样返回；脚本失败 → 1；成功 → 0。`cmd` 与 POSIX shell 直接使用进程退出码。

---

## 3. 超时、取消与进程树

- 计时器到时：标记 `timedOut` → `killTree(pid, { signal: 'SIGKILL' })` → 返回带部分输出的结果。
- `ToolContext.signal` 取消：同样 `killTree`，结果为 `[aborted]`。
- Unix 因为 `detached: true` 形成独立进程组，`kill(-pid)` 可一次清理 shell 与孙进程；Windows 用 `taskkill /PID /T /F`。
- 内核还有外层 `toolTimeoutMs` 竞速；本工具的内层超时通常先触发，保证能返回已捕获输出。
- spawn 失败（shell 不存在、权限）→ `[shell_failed]`。

---

## 4. 结果格式

```text
exit code: 0
stdout:
hello
stderr: (empty)
```

- 非零退出、被信号终止、超时、取消 → `isError: true`。
- stdout 与 stderr 合计超过 `maxOutputChars` → 末尾 `[... 输出已截断（stdout+stderr 合计），上限 N 字符]`。
- `data`：`{ exitCode, signal, timedOut, aborted, truncated, shell }`，供 UI 使用。

`preview()` 返回 `运行: <命令首行>` 与 shell/cwd/超时信息，审批界面可展示。

---

## 5. 测试

`plugins/tools-shell/test/tools-shell.test.ts`（9 个，真实子进程）：

- `echo hello` 成功、stdout 捕获、stderr empty；
- 非零退出码（`node -e "process.exit(3)"`）；
- stderr 与 UTF-8 中文输出；
- 100ms 超时终止长任务并快速返回；
- cwd 子目录与 `..` 逃逸拒绝；
- 输出上限截断（stdout/stderr 合计）；
- 多字节字符跨 chunk 不产生 U+FFFD（`StringDecoder`）；
- 注解与插件 setup 注册。

双平台 CI 运行；Windows 同时验证 PowerShell 退出码与编码前缀。

---

## 6. 已知限制

- 不支持交互式 stdin / PTY；需要 pty 的能力应作为可选插件（M4）。
- 不解析命令语义；高危识别在 `policy-default`，工具本身只标注 `risk: high`。
- 后台常驻进程不会被跟踪；命令结束即返回，残留进程清理不在 v1 承诺。
- 继承完整环境变量；不要把长期密钥放进命令或输出。
- 大输出会被截断；达到上限后仍继续读取并丢弃，命令本身不会被提前终止（除非超时/取消），避免截断改变退出行为。
- 输出按字符计上限，不是字节；UTF-8 多字节字符不会再被 chunk 边界拆坏。
