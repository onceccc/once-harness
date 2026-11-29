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

- 左侧：竖向 activity bar（**会话 / 插件**图标）与宿主连接状态；插件列表不再常驻。
- 右侧：对话区、输入框；写入类工具会弹出**审批**；查看插件说明时切换为 README 视图。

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

### 应用内引导（推荐）

第一次启动且没有可用 Provider 时，桌面会自动弹出「配置模型」：

1. 选择 Anthropic、OpenAI / ChatGPT 或「OpenAI 兼容网关（DeepSeek 等）」。
2. 输入 API Key；兼容网关还需要 Base URL 与模型名（例如 `https://api.deepseek.com`、`deepseek-chat`）。
3. 点击「保存并重启宿主」。Key 写入系统钥匙串，`~/.once/config.json` 只保存 `${keychain:…}` 占位符；宿主自动重启并出现在模型下拉框中。

说明：

- 「OpenAI / ChatGPT」使用 OpenAI API Key（`sk-…`，在 platform.openai.com 创建），ChatGPT Plus 订阅本身不能直接当 API Key 使用。默认模型为 `gpt-4.1` / `gpt-4o`。
- 默认发行版只有**一个** OpenAI 兼容 Provider 实例：OpenAI、DeepSeek 与兼容网关三选一。后配置的会替换前一个的 `baseUrl` / `models`，并覆盖同名钥匙串条目 `OPENAI_API_KEY`；需要同时保留多个端点时，得用独立的 Provider 插件（当前引导不支持多 profile）。
- 切换 Provider 时，若当前模型不属于新 Provider，会自动切到新 Provider 的默认模型；同一 Provider 下会保留你已选的模型。

点击输入框左侧的齿轮可以随时重新打开引导；下拉框用于切换当前会话模型，运行中的 turn 结束后才能切换。若暂时不想配置，关闭引导后仍可使用离线的 `mock/scripted` 演示模型。

### 配置文件

应用内引导写入的就是下面这份配置。也可以手动编辑，配置文件位置：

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

DeepSeek 的 `https://api.deepseek.com/anthropic` 是 **Anthropic 兼容**端点，不能配在 `@once/plugin-provider-openai` 下（会追加 `/chat/completions` 并返回 404）；OpenAI 兼容端点用 `https://api.deepseek.com`。模型 id 以 `GET /models` 为准，例如 `deepseek-flash`。

### API key：系统钥匙串（推荐）或环境变量

宿主支持两种插值，均在启动时解析：

| 写法 | 来源 | 说明 |
| --- | --- | --- |
| `${keychain:NAME}` | macOS Keychain / Windows Credential Manager（服务名 `once-harness`） | 推荐；桌面从 Finder / 开始菜单启动也能用 |
| `${env:NAME}` | 进程环境变量 | 适合 CI 与终端启动 |

先用 CLI 把密钥写入系统钥匙串（服务名固定 `once-harness`）：

```bash
once keychain set ANTHROPIC_API_KEY   # 隐藏输入；也可 echo -n KEY | once keychain set NAME
once keychain get ANTHROPIC_API_KEY   # 需要时读取（输出到 stdout）
once keychain delete ANTHROPIC_API_KEY
```

然后把配置里的 `${env:ANTHROPIC_API_KEY}` 换成：

```json
{
  "model": "anthropic/claude-sonnet-5-5",
  "pluginsConfig": {
    "@once/plugin-provider-anthropic": {
      "apiKey": "${keychain:ANTHROPIC_API_KEY}"
    }
  }
}
```

- `${keychain:NAME}` 找不到条目时回退同名环境变量，并在启动日志里告警（每个名字一次）；两者都没有时报错，错误信息只包含名字，不包含值。
- 钥匙串条目限制为可打印 ASCII（API key / token 通常满足）。写入不会把密钥放进进程参数或 shell 历史。
- `~/.once/config.json` 里只放 `${keychain:...}` 或 `${env:...}` 占位符，不要写明文。
- **从 Finder / 开始菜单启动的应用不会继承只在终端里 export 的变量**，这是优先用钥匙串的原因。若确实要写明文，请限制文件权限：

  ```bash
  chmod 600 ~/.once/config.json
  ```

- 密钥不会写入会话事件或日志；Provider 错误信息只报告缺失，不回显 key；`config.get` 对 `apiKey` / `token` / `secret` 等字段返回 `[redacted]`。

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

### 长会话：模型摘要压缩（可选）

`@once/plugin-context-budget` 默认用提取式摘要（不调用模型）。需要更高质量时，让它用当前模型生成摘要：

```json
{
  "plugins": ["@once/plugin-context-budget"],
  "pluginsConfig": {
    "@once/plugin-context-budget": {
      "summarizer": "model",
      "modelMaxInputChars": 8000,
      "modelTimeoutMs": 15000,
      "maxModelCallsPerSession": 10
    }
  }
}
```

- 每次压缩可能多一次模型请求（延迟与费用），超时或失败自动回退提取式，turn 不受影响。
- 摘要请求不写入会话历史，也不计入内核 usage；预算按调用次数与输入字符粗略控制。
- 缓存按 `seq` 与裁剪点复用；插件重载或宿主重启后会重新生成。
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

另外宿主内置离线 `mock` Provider 与 `echo` / `demo_write` 演示工具；它们没有 README，不会出现在桌面插件列表。

### 查看状态与说明

点击左侧 activity bar 的插件图标查看插件列表，每项显示名称、状态与一行功能说明：

- `active`：正常。
- `failed`：setup 失败或超时，悬停可看 `lastError`。
- `unloaded` / `skipped`：已停用或平台不匹配。

列表只展示随应用分发且带 README 的插件。点击某个插件，主区域会打开它的 README（用途、配置、注册能力、权限与风险），点「← 返回对话」或按 Esc 回到对话。

插件声明了可配置项时，行尾会出现齿轮按钮；点击后在主区域打开设置页，按字段填写并保存即可。配置写入 `~/.once/config.json` 的 `pluginsConfig.<插件名>`，保存后宿主自动重启生效；把输入框留空并保存会删除该键、回退到默认值。启停与安装仍需 CLI（见下）。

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

### 审计导出（可选）

需要记录「哪个会话调用了哪些工具、是否被拒绝、turn 如何结束」时，可启用本地审计插件（默认关闭，不发网络）：

```json
{
  "plugins": ["@once/plugin-audit-export"],
  "pluginsConfig": {
    "@once/plugin-audit-export": {
      "enabled": true,
      "mode": "redacted"
    }
  }
}
```

- 文件位置：`~/.once/plugins/@once/plugin-audit-export/audit/events-YYYY-MM-DD.jsonl`（UTC 分日）。
- `mode: "redacted"`：完整事件，字段名与常见凭据形态（Bearer、`sk-`、私钥块等）替换为 `[redacted]`。
- `mode: "metadata"`：只记录事件类型、工具名、决策与计数，不写消息和工具输出。
- 审计文件是敏感数据（权限 0600），长期开启需要自行清理；插件不做轮转、加密或上传。

### 进程隔离插件（可选）

需要把不受完全信任的本地插件与宿主隔离开（崩溃、事件循环阻塞不影响宿主）时，用 sidecar 桥：

```json
{
  "plugins": ["@once/plugin-sidecar"],
  "pluginsConfig": {
    "@once/plugin-sidecar": {
      "module": "/Users/me/plugins/my-plugin.mjs",
      "capabilities": ["tools", "hooks", "events"]
    }
  }
}
```

- `module` 必须是**绝对路径或包说明符**；相对路径会被拒绝，项目配置也不能引入插件。
- 子进程只继承过滤后的环境变量（PATH / HOME / TEMP 等 + 你显式传入的 `env`），密钥不会自动带过去。
- 能力开关：`tools` / `providers` / `commands` / `hooks` / `events`；未授予的注册在启动时直接失败。
- 子进程崩溃时该插件的调用返回 `[sidecar_unavailable]`，宿主与其他插件继续运行；不会自动重启，需要 `plugin reload`。
- **这不是安全沙箱**：子进程仍有完整文件/网络权限，只运行你信任的代码。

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
| `~/.once/config.json` | 用户配置（推荐只放 `${keychain:...}` / `${env:...}` 占位符） |
| `~/.once/sessions/<id>/events.jsonl` | 会话事件（durable 日志） |
| `~/.once/plugins/` | 用户安装的插件与 lockfile |
| `~/.once/run/host.json` | 运行中宿主的本机地址与 token（权限 0600，退出删除） |

- 宿主只监听 `127.0.0.1`，WebSocket 需要随机 token；桌面渲染层无 Node 权限。
- 会话内容会发送给你选择的模型厂商；请阅读其数据政策。
- 工具输出与会话事件会落盘；涉及机密的插件应自行脱敏。
- 删除全部数据：退出应用后删除 `~/.once`（Windows 为 `%USERPROFILE%\.once`）。系统钥匙串中的条目不在该目录下，需 `once keychain delete <NAME>` 单独清理。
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
| 启动告警「钥匙串未提供 NAME，已回退到环境变量」 | `${keychain:NAME}` 条目不存在，env 有同名变量 | `once keychain set NAME` 写入钥匙串，或去掉该告警改用 `${env:NAME}` |
| `引用了未设置的钥匙串条目` | 钥匙串与环境变量都没有该名字 | 按提示执行 `once keychain set <NAME>`（配置里只写占位符） |
| `密钥只能包含可打印 ASCII 字符` | 钥匙串值含换行或非 ASCII | 钥匙串只用于 API key / token；其他文本不要放进去 |
| 工具不出现 | 插件 failed，或工具被上下文插件过滤 | 看「插件」tab 的 `lastError`；检查插件配置 |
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
- 没有工作目录选择器与插件启停按钮；工作目录依赖配置，启停依赖 CLI。插件设置页只覆盖插件声明过的配置项。
- 一个会话同时只允许一个活跃 turn；重复提交返回 `session_busy`。
- 安装包当前未签名/公证（已决策不采购证书）；签名状态以 release notes 为准，首次打开需手动放行。
- 无自动更新（macOS 更新要求签名，与证书决策一并暂缓）。
- API key 推荐用 `once keychain` + `${keychain:NAME}`，也支持 `${env:NAME}`。
- 默认插件与宿主同权限运行；可用 `@once/plugin-sidecar` 做进程隔离，但它不是安全沙箱。只安装可信来源的插件。
