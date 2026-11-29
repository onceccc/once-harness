# once 用户指南

once 是一个可插拔的编码 Agent：内核很小，模型、工具、权限、提示词与存储都由插件提供。桌面客户端只负责对话与审批，所有能力仍可在运行时插拔。

本指南面向使用桌面应用的用户；开发与架构文档见 [README](../README.md) 与 [docs/](.)。

---

## 1. 安装

### macOS

1. 下载 `once-<version>-<arch>.dmg`。
2. 打开 dmg，把 `once.app` 拖到「应用程序」。
3. 从 Launchpad 或「应用程序」启动。

- 当前发布可能未签名/公证（见 release notes 的签名状态）。首次打开若被 Gatekeeper 拦截，请在「系统设置 → 隐私与安全性」中放行，或右键 `once.app` → 打开。
- 支持 macOS 12 及以上；Apple Silicon 与 Intel 需对应架构的构建。

### Windows

1. 下载 `once-<version>-setup.exe`。
2. 运行安装包，按提示完成安装（默认当前用户，无需管理员）。
3. 从开始菜单或桌面快捷方式启动。

- 未签名构建会触发 SmartScreen「未知发布者」提示，选择「更多信息 → 仍要运行」。
- 支持 Windows 10/11 x64。

### 校验下载

发布页提供 `SHA256SUMS.txt`：

```bash
shasum -a 256 -c SHA256SUMS.txt     # macOS
certutil -hashfile once-<version>-setup.exe SHA256   # Windows
```

### 卸载

- macOS：把 `once.app` 移到废纸篓。
- Windows：设置 → 应用 → once → 卸载。
- 用户数据不会随应用自动删除；见第 5 节。

---

## 2. 第一次使用

打开应用后会看到：

- 左侧：**会话列表**、**插件状态**、宿主连接状态。
- 右侧：对话区、输入框；写入类工具会弹出**审批**。

宿主由 main 进程自动启动；状态显示 `ready` 即可使用。默认模型是离线的 `mock/scripted`，用于验证界面与审批流程：

| 输入 | 行为 |
| --- | --- |
| `hello` | 调用只读 `echo` 工具并回复结果 |
| `write: 内容` | 触发 `demo_write` 审批；允许后只返回 diff，不写磁盘 |

要真正读写项目，请按第 3 节配置真实模型与工作目录。

### 工作目录

桌面端当前没有工作目录选择器，会话使用配置中的 `cwd`：

- 若 `~/.once/config.json` 配置了 `"cwd"`，它作为默认工作目录。
- 否则使用启动桌面进程时的工作目录；从 Finder / 开始菜单启动时可能是 `/` 或安装目录，不建议依赖。

推荐在配置中显式设置：

```json
{
  "cwd": "/Users/me/projects/my-app"
}
```

Windows 示例：`"cwd": "C:\\Users\\me\\projects\\my-app"`。

### 审批

- **允许一次**：只执行本次调用。
- **本会话允许**：本会话内同一工具不再询问。
- **拒绝**：模型收到结构化错误后继续，不会挂起。
- 按 Esc 等同拒绝。
- 默认审批超时为 300 秒；超时按拒绝处理。

---

## 3. 配置真实模型

配置文件位置：

| 平台 | 路径 |
| --- | --- |
| macOS / Linux | `~/.once/config.json` |
| Windows | `%USERPROFILE%\.once\config.json` |

修改后重启桌面应用生效。配置文件至少包含 `model` 与对应 Provider 的凭据。

### Anthropic

```json
{
  "model": "anthropic/claude-sonnet-5-5",
  "cwd": "/Users/me/projects/my-app",
  "pluginsConfig": {
    "@once/plugin-provider-anthropic": {
      "apiKey": "${env:ANTHROPIC_API_KEY}"
    }
  }
}
```

### OpenAI

```json
{
  "model": "openai/gpt-4.1",
  "cwd": "/Users/me/projects/my-app",
  "pluginsConfig": {
    "@once/plugin-provider-openai": {
      "apiKey": "${env:OPENAI_API_KEY}"
    }
  }
}
```

### DeepSeek / 其他 OpenAI 兼容网关

```json
{
  "model": "openai/deepseek-chat",
  "cwd": "/Users/me/projects/my-app",
  "pluginsConfig": {
    "@once/plugin-provider-openai": {
      "apiKey": "${env:DEEPSEEK_API_KEY}",
      "baseUrl": "https://api.deepseek.com",
      "includeUsage": false
    }
  }
}
```

### API key 与环境变量

- `${env:VAR}` 在宿主启动时插值；缺失时错误信息只包含变量名。
- **从 Finder / 开始菜单启动的应用不会继承只在终端里 export 的变量**。此时可以在配置中直接写 `"apiKey": "..."`，并限制文件权限：

  ```bash
  chmod 600 ~/.once/config.json
  ```

- 更安全的做法是从终端启动应用（会继承环境变量），或使用系统级用户环境变量。
- 密钥不会写入会话事件或日志；Provider 错误信息只报告缺失，不回显 key。

### 常用配置项

```json
{
  "model": "anthropic/claude-sonnet-5-5",
  "cwd": "/Users/me/projects/my-app",
  "limits": {
    "maxSteps": 40,
    "toolTimeoutMs": 120000,
    "approvalTimeoutMs": 300000,
    "maxToolOutputChars": 30000
  },
  "pluginsConfig": {
    "@once/plugin-policy-default": { "mode": "ask" },
    "@once/plugin-context-budget": { "maxInputTokens": 60000 }
  }
}
```

- `limits` 支持 `maxSteps`、`toolTimeoutMs`、`approvalTimeoutMs`、`maxToolOutputChars`、`maxParallelTools`、`setupTimeoutMs`、`drainTimeoutMs`、`disposeTimeoutMs`。
- `pluginsConfig` 只对用户级配置生效；项目级 `.once/config.json` 中的该字段会被忽略（安全默认）。
- 配置写错时，宿主启动会失败并在界面/日志中显示具体字段。

---

## 4. 插件

### 默认插件

桌面宿主默认启用：

| 插件 | 能力 |
| --- | --- |
| `@once/plugin-provider-anthropic` | Anthropic Messages API |
| `@once/plugin-provider-openai` | OpenAI Chat Completions 与兼容网关 |
| `@once/plugin-prompt-default` | 系统提示词、工作目录、平台 |
| `@once/plugin-tools-fs` | read / write / edit / glob / grep |
| `@once/plugin-tools-shell` | 执行 shell 命令 |
| `@once/plugin-policy-default` | 只读放行、写入/命令询问、高危拒绝 |
| `@once/plugin-store-jsonl` | JSONL 会话存储与恢复 |
| `@once/plugin-context-budget` | 长会话压缩视图 |

另外宿主内置离线 `mock` Provider 与 `echo` / `demo_write` 演示工具。

### 查看状态

左侧插件面板显示每个插件的状态：

- `active`：正常。
- `failed`：setup 失败或超时，悬停可看 `lastError`。
- `unloaded` / `skipped`：已停用或平台不匹配。

插件面板目前只读；需要启停或安装时使用 CLI（见下）。

### 选择启用哪些插件

在用户配置中写 `plugins` 会**替换**默认集合：

```json
{
  "model": "anthropic/claude-sonnet-5-5",
  "plugins": [
    "@once/plugin-provider-anthropic",
    "@once/plugin-prompt-default",
    "@once/plugin-tools-fs",
    "@once/plugin-tools-shell",
    "@once/plugin-policy-default",
    "@once/plugin-store-jsonl",
    "@once/plugin-context-budget"
  ]
}
```

项目级配置只能在这个集合里**禁用**插件，不能引入新插件。

### 安装/启停插件（需要 Node 与 npm）

桌面安装包不捆绑 CLI 与 npm。安装第三方插件或运行时启停，需要从源码仓库使用 CLI（Node ≥ 24），并让它连接正在运行的桌面宿主（二者默认共用 `~/.once`）：

```bash
npm install
npm run build

node apps/cli/dist/main.js plugin list
node apps/cli/dist/main.js plugin add some-plugin@1.2.0
node apps/cli/dist/main.js plugin disable @once/plugin-tools-shell
node apps/cli/dist/main.js plugin enable @once/plugin-tools-shell
node apps/cli/dist/main.js plugin reload @once/plugin-provider-openai
node apps/cli/dist/main.js plugin remove some-plugin
```

- 有桌面宿主运行时，CLI 读取 `~/.once/run/host.json` 并连接它；没有宿主时启动一次性嵌入式宿主。
- 安装只接受 npm 包说明符；安装到 `~/.once/plugins` 并写入 lockfile。随发行版内置的插件只能停用，不能删除。
- **一次性嵌入式宿主中的 enable/disable 不会跨进程保留**；要持久化，请写用户配置的 `plugins`，或在运行中的宿主里操作。
- 缺少 npm 时 `plugin add` 会返回明确错误；已有插件仍可启停。
- 修改插件配置后需要 `plugin reload` 或重启应用。

---

## 5. 数据、隐私与清理

| 路径 | 内容 |
| --- | --- |
| `~/.once/config.json` | 用户配置（可能含 API key） |
| `~/.once/sessions/<id>/events.jsonl` | 会话事件（durable 日志） |
| `~/.once/plugins/` | 用户安装的插件与 lockfile |
| `~/.once/run/host.json` | 运行中宿主的本机地址与 token（权限 0600，退出删除） |

- 宿主只监听 `127.0.0.1`，WebSocket 需要随机 token；桌面渲染层无 Node 权限。
- 会话内容会发送给你选择的模型厂商；请阅读其数据政策。
- 工具输出与会话事件会落盘；涉及机密的插件应自行脱敏。
- 删除全部数据：退出应用后删除 `~/.once`（Windows 为 `%USERPROFILE%\.once`）。
- 同一数据目录同一时间只允许一个宿主写入；`once serve` 与桌面同时运行会冲突。

---

## 6. 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| macOS 提示「无法打开，因为无法验证开发者」 | 未签名/公证构建 | 系统设置 → 隐私与安全性 → 仍要打开；或右键打开 |
| Windows 提示「未知发布者」 | 未签名构建 | SmartScreen → 更多信息 → 仍要运行 |
| 宿主状态 `failed`，重复重启后停止 | 配置错误、插件 setup 失败或数据目录被占用 | 看界面错误与终端日志；修复配置或关闭占用进程 |
| `数据目录已被 pid ... 的宿主占用` | 已有桌面/`once serve` 在使用同一数据目录 | 关闭另一个宿主，或设置 `ONCE_DESKTOP_DATA_DIR` 使用独立目录 |
| `缺少 API Key` / `no_provider` | 模型前缀无对应 Provider，或 key 未配置 | 检查 `model` 的 `<provider>/<model>` 前缀与 `pluginsConfig` 的 `apiKey` |
| 工具不出现 | 插件 failed，或工具被上下文插件过滤 | 看插件面板 `lastError`；检查插件配置 |
| 写入/命令没有弹审批，直接失败 | 没有声明审批能力的客户端，或审批超时 | 使用桌面客户端；检查 `approvalTimeoutMs` |
| 会话列表为空但磁盘有数据 | store 插件未启用或数据目录不同 | 确认 `@once/plugin-store-jsonl` 与 `dataDir` |
| 关闭窗口后宿主还在 | 关闭流程会先 stop 宿主；若异常退出可等待或手动结束进程 | 重新启动应用会接管陈旧 endpoint |
| 消息没有 Markdown 样式 | 当前按纯文本展示 | 已知限制 |
| CLI `plugin ...` 连接不上 | 桌面宿主未运行或数据目录不同 | 用 `--data-dir` 指向同一目录，或先启动桌面 |

### 日志

从终端启动可以看到 main 与宿主日志：

```bash
# macOS
/Applications/once.app/Contents/MacOS/once
# Windows（在 cmd 中）
"%LOCALAPPDATA%\Programs\once\once.exe"
```

- 宿主日志写 stderr；`ONCE_DEBUG=1` 开启 debug 级别。
- 报告问题时请提供：once 版本、macOS/Windows 版本、复现步骤、去掉密钥后的配置与相关日志。

---

## 7. 已知限制

- 消息按纯文本展示，不支持 Markdown 渲染。
- 没有工作目录选择器、设置界面与插件启停按钮；分别依赖配置与 CLI。
- 一个会话同时只允许一个活跃 turn；重复提交返回 `session_busy`。
- 安装包当前可能未签名/公证；签名状态以 release notes 为准。
- 无自动更新、无钥匙串；API key 由配置或环境变量提供。
- 插件与宿主同权限运行，没有沙箱；只安装可信来源的插件。
