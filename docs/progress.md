# 项目进度台账

> 最后更新：2026-11-27
> 本文档是唯一进度来源。**每次完成里程碑或引入依赖，必须更新**。
> 状态口径：`已完成` = 有自动化测试或实跑证据；`部分` = 有代码但缺验证或只覆盖一部分；`未开始` = 无代码。

---

## 1. 总览

| 里程碑 | 内容 | 状态 | 完成度 | 卡在哪 |
|---|---|---|---|---|
| **M1** | 内核 + 平台层 + CLI + Mock Provider | 已完成 | 95% | 双平台 CI 通过；仅真实 Provider 调用未验证 |
| **M2** | 执行器分级并发 + 权限审批 | 部分 | 60% | 终端与 Web 审批可用，Diff 可视化未做 |
| **M3** | 桌面 IDE（Electron + Monaco） | 部分 | 95% | 功能齐备且 Electron 已启动验证；仅剩界面视觉走查 |
| **M4** | 诊断回流 + Diff 审批 + 会话恢复 | 部分 | 90% | 三项均已完成；诊断链路只在 macOS 验证过 |
| **M5** | 上下文摘要压缩 + MCP + Hooks | 部分 | 85% | 三项均已完成；MCP 只实现了 tools（resources/prompts 未做） |
| **M6** | 双端打包签名 + 自动更新 | 部分 | 99% | 打包、图标、NSIS 安装器与 GitHub Releases 分发已完成；仅剩代码签名与自动更新（均依赖外部资源） |

**整体判断**：已具备可运行的「内核 + CLI + Web 界面」。Electron 外壳与打包尚未验证，因此还不能称为「可分发的跨平台桌面 IDE」。

---

## 2. 已完成（有证据）

### 2.1 代码模块

| 包 | 文件数 | 说明 | 验证方式 |
|---|---|---|---|
| `packages/core` | 11 | 消息/事件/会话/上下文/主循环，零 IO | 5 个单元测试 |
| `packages/platform` | 6 | Shell 探测、killTree、EOL、路径、编码 | 间接（端到端 + CI 待跑） |
| `packages/runtime` | 6 | 注册表、schema 校验、执行器、策略、存储 | 10 个单元测试 |
| `packages/tools-builtin` | 8 | read / write / edit / glob / grep / bash | 10 个单元测试（含 CRLF 保留） |
| `packages/provider-mock` | 1 | 脚本化回放 | 端到端 |
| `packages/provider-common` | 1 | SSE 解析、流式请求 | 9 个单元测试 |
| `packages/provider-openai` | 1 | OpenAI 兼容协议适配 | 4 个测试（本地假服务器） |
| `packages/provider-anthropic` | 1 | Anthropic Messages 适配 | 4 个测试（本地假服务器） |
| `apps/cli` | 3 | 事件渲染、审批、演示工作区 | 实跑 |
| `apps/desktop` | 2 + 3 | HTTP/SSE 服务、Electron 薄壳、Web 界面 | 接口与事件流实跑 |

### 2.2 可运行能力

| 能力 | 命令 | 状态 |
|---|---|---|
| 演示闭环（读 -> 改 -> 执行验证） | `npm run demo` | 实跑通过，`stop=end_turn`，步数 4 |
| 类型检查 + 全部测试 | `npm run verify` | 77 个测试全过 |
| 会话恢复 | `--resume <sessionId>` | 实跑通过，沿用原 ID |
| 事件与检查点落盘 | 自动 | `.once-harness/agents/main/sessions/<id>/` |
| 接入 OpenAI 兼容模型 | `--provider openai` | 代码完成，**未真实调用** |
| 接入 Anthropic | `--provider anthropic` | 代码完成，**未真实调用** |
| **Web 界面（三栏：文件树 / 编辑器 / 对话）** | `npx tsx apps/desktop/src/server.ts` | **实跑通过**（接口 200、事件流、任务执行） |
| **界面审批链路** | 同上 | **实跑通过**：`approval.request` → 批准 → `tool.completed` 退出码 0 |
| **界面中断** | 同上 | **实跑通过**：空闲返回 409；执行中返回 ok，`stopReason=aborted` |
| Diff 审批视图 | 界面「查看变更」按钮 | 已实现，**未做视觉验证**（依赖 Monaco CDN） |
| 文件树折叠 | 界面左侧 | 已实现，**未做视觉验证** |
| **LSP 诊断回流** | 界面自动上报 → `POST /api/context` | **链路打通**：接口返回 ok，注入逻辑有单测；真实 Monaco 诊断未做视觉验证 |
| **Electron 窗口** | `npx electron apps/desktop` | **实跑通过**：v45.5.0，5 个进程，后端 4317 端口 200，日志无错误 |
| **MCP 外部工具** | `--mcp "node .../mcp-server.mjs"` | **实跑通过**：连接成功，`echo` 与内置工具并列注册 |
| **Hooks 扩展** | 通过 `TurnDeps.hooks` 注入 | 单测覆盖：提示词改写、工具拒绝/改参/改写结果、异常降级 |
| **上下文摘要压缩** | 超预算时自动触发 | 5 个单测覆盖：保留首尾、摘要裁剪、异常降级、工具结果压缩比 |
| **CLI 能力验证** | `npm run verify:cli` | CI 通过：MCP 工具注册、会话恢复、无效会话被拒绝 |
| **本地打包** | `npm run build` + `npx electron-builder --mac --dir` | 实跑通过：`release/mac/once-harness.app` 启动后 `state=200` |
| **安装包产出** | CI 双平台各自执行 | CI 通过：macOS `once-harness-0.1.0-arm64.dmg`（115 MB）；Windows `once-harness-0.1.0-setup.exe` NSIS（115 MB） |
| **产物完整性检查** | `node scripts/check-package.mjs` | CI 通过：优先发现 dmg/portable，回退到 app/win-unpacked |
| **GitHub Releases 分发** | 打 `v*` tag 触发 `release.yml` | 实跑通过：draft release `v0.1.0`，含 dmg 115 MB + portable 105 MB |
| **应用图标** | `npm run make:icons` → `apps/desktop/build/icon.{icns,ico}` | 实跑通过：icns 401 KB / ico 38 KB（7 个尺寸）；已进 .app，`Info.plist` 的 `CFBundleIconFile` 指向 `icon.icns`，应用启动后 `state=200` |

### 2.3 工程与文档

| 项 | 状态 |
|---|---|
| monorepo（npm workspaces，10 个包） | 完成 |
| CI 配置（macOS + Windows 矩阵） | **双平台通过**，均含构建 + 打包 + 产物检查（run 46037618090：Windows 1m31s / macOS 17s） |
| 远程仓库 | `git@github.com:onceccc/once-harness.git`，main 已同步 |
| `docs/requirements.md` | 完成（v0.3） |
| `docs/knowledge/`（8 份） | 完成 |
| `docs/progress.md`（本文） | 完成 |

---

## 3. 进行中

**M3 桌面 IDE**，当前 95%。已完成部分见 2.2。剩余：

1. 界面视觉走查（Diff 视图、文件树、审批卡片只做了代码实现，未逐项确认渲染效果）。
2. Windows 全链路（含 Electron 在 Windows 上的启动与 PowerShell 分支）。

---

## 4. 未开始

| 项 | 说明 |
|---|---|
| MCP 资源与提示词 | 只实现了 tools，resources / prompts 未做 |
| 模型摘要器 | 接口已留（`Summarizer`），但只实现了提取式；调用模型的版本未做 |
| 代码签名 | 需 Apple Developer 证书 / Windows Authenticode；未签名包在他人机器上会被系统拦截 |
| 自动更新 | 需 `electron-updater` + 稳定发布渠道；release 目前是 draft |
| 自动更新实测 | `electron-updater` 未接入；release 目前是 draft，无稳定更新源 |

---

## 5. 验证矩阵

> 「无证据」= 没有跑过，不能算完成。

> CI（`.github/workflows/ci.yml`）执行 `npm run verify` + `npm run demo`，
> 首次双平台通过：run [46033310124](https://github.com/onceccc/once-harness/actions/runs/46033310124)
> —— Windows 1m6s / macOS 9s，78 个测试全过。

| 功能 | macOS | Windows | 真实服务 |
|---|---|---|---|
| 类型检查 + 78 个测试 | 通过 | **CI 通过** | — |
| 演示闭环（read → edit → bash） | 实跑通过 | **CI 通过** | — |
| 内核逻辑（消息序列/参数回灌/步数/中断/压缩） | 通过 | **CI 通过** | — |
| 执行器并发 / 超时 / 中断 | 通过 | **CI 通过** | — |
| Shell 探测 | 实跑（zsh） | **CI 通过**（pwsh 真实执行） | — |
| killTree | 实跑 | **CI 通过**（taskkill 分支） | — |
| CRLF 保留 | 测试通过 | **CI 通过** | — |
| 路径大小写 / 越界 | 测试通过 | **CI 通过** | — |
| 工具层（read/write/edit/glob/grep/bash） | 10 测试 | **CI 通过**（bash 走真实 PowerShell） | — |
| OpenAI 协议翻译 | 本地假服务器 | 平台无关 | **未真实调用** |
| Anthropic 协议翻译 | 本地假服务器 | 平台无关 | **未真实调用** |
| Hooks（提示词/工具/轮次） | 测试通过 | **CI 通过** | — |
| 上下文摘要压缩 | 测试通过 | **CI 通过** | — |
| MCP 外部工具接入 | 实跑通过 | **CI 通过**（`verify:cli`） | — |
| 会话恢复 | 实跑通过 | **CI 通过** | — |
| Web 界面接口 + SSE 事件流 | 实跑通过 | **CI 通过**（`verify:desktop`） | — |
| 界面审批链路 | 实跑通过 | **CI 通过** | — |
| 界面中断（含打断审批） | 实跑通过 | 未跑（CI 未覆盖） | — |
| LSP 诊断回流 | 接口 + 单测 | 未跑（CI 未覆盖） | — |
| Monaco 编辑器与 Diff 视图 | **未做视觉验证** | 未验证 | — |
| Electron 窗口 | 实跑通过（v45.5.0） | **未验证** | — |

---

## 6. 已知缺口

### 6.1 架构债

| 编号 | 问题 | 影响 |
|---|---|---|
| A-1 | `JsonlStore` 未抽接口 | 换存储要改调用方 |
| A-2 | ~~上下文压缩是丢弃而非摘要~~ | 已实现提取式摘要，可替换为模型摘要 |
| A-4 | 单进程运行（HTTP 服务内直接跑 Agent） | 崩溃会带走整个界面服务 |
| A-5 | `bash` 用 `child_process` 而非 pty | 不支持交互式命令 |
| A-6 | ~~Provider 无请求级超时~~ | 已实现首字节超时（60s） |
| A-7 | 无自动重试 | 网络抖动直接失败 |
| A-8 | 静态资源未使用 Electron 的 `file://`，依赖本地端口 | 端口冲突时需要改端口 |

### 6.2 未验证项（不能算完成）

1. 真实模型调用（无 API Key）。
2. 界面视觉走查（Monaco 渲染、Diff 视图、文件树折叠的实际效果）。
3. Monaco 在无网环境的降级路径。
4. Electron 在 Windows 上的启动（macOS 已验证）。
5. CI 未覆盖的部分：界面中断、Electron 启动（只在 macOS 手工跑过）。

---

## 7. 下一步（按价值排序）

| 优先级 | 事项 | 理由 |
|---|---|---|
| P0 | 界面视觉走查（Diff / 文件树 / 审批卡片） | 代码完成但未逐项确认渲染 |
| P1 | 真实 Provider 端到端验证 | 需 API Key，唯一无法自行补齐的环节 |
| P1 | 发布 draft release | 目前每次 tag 产物停在 draft，需人工点发布才对用户可见 |
| P2 | `JsonlStore` 接口抽象（A-1） | 兑现扩展点承诺 |
| P2 | 模型摘要器（`ModelSummarizer`） | 提取式摘要会丢细节 |
| P3 | 代码签名 + 自动更新 | 需证书与发布渠道，外部依赖 |

---

## 7.1 开发环境约束（2026-11-27 实测）

| 项 | 现象 | 影响 |
|---|---|---|
| github.com HTTPS | 可用但极慢，实测约 44 KB/s | 15 MB 的包需 6 分钟，必须断点续传 |
| Release CDN | 间歇性 000 超时 | 单次下载易中断 |
| Homebrew | 要求 git ≥ 2.30，系统为 **2.21.1**，触发「从源码编译 git」 | `brew install` 实际不可用 |
| `~/.npmrc` 中的 http-proxy | 读到配置但 curl 使用后 exit 5 | 该代理不可用 |
| SSH (22) 到 github.com | 正常 | `git push` 不受影响 |

**应对**：gh 未走 brew，直接从 v2.106.0 的 `macOS_amd64.zip` 断点续传安装到 `~/.local/bin/gh`。
后续需要下载 GitHub 资产时，优先考虑国内镜像（清华 TUNA / 中科大 / 腾讯），并分片续传。

---

## 8. 自行核验方式

```bash
npm run verify     # 类型检查 + 77 个测试
npm run demo       # 端到端演示，无需任何凭据

# Web 界面
npx tsx apps/desktop/src/server.ts --cwd . --port 4317
# 浏览器打开 http://127.0.0.1:4317
```

核对规模：

```bash
find packages apps -name "*.ts" -o -name "*.cjs" -o -name "*.js" | wc -l
find packages -name "*.test.ts" | wc -l
```
