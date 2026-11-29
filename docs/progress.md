# once-harness 实施进度

| 项目 | 内容 |
| --- | --- |
| 依据 | [architecture.md](architecture.md) v1.1、[roadmap.md](roadmap.md) |
| 最近更新 | 2026-11-29 |
| 当前阶段 | M3 已关闭；M4 除 M4-02 外全部完成。按 D-17 暂不采购证书：M3-04 真实签名与 M4-02 一并暂缓 |
| 下一阶段 | 维护与发布：人工发布 `v0.3.0` draft；如后续采购证书，按 signing.md / roadmap 恢复 M3-04 与 M4-02 |

> 规则：每完成一个任务、每次契约或行为变化，都必须同步更新本文件与 [知识库](knowledge/README.md)。
> 状态图例：✅ 已完成并验证 / 🟡 已实现或已配置，尚未完成阶段门 / ⬜ 未开始。

---

## 1. 状态总览

### 贯穿工作

| ID | 任务 | 状态 | 证据 / 说明 |
| --- | --- | --- | --- |
| X-01 | CI 双平台矩阵 | ✅ | [run 46169242363](https://github.com/onceccc/once-harness/actions/runs/46169242363)：macOS 与 Windows 的 `npm run verify` 均通过 |
| X-02 | 不变量静态门禁 | ✅ | `scripts/check-kernel.mjs`：内核 `node:*` / `process` / 越界 import、零运行时依赖、仅 host/plugin-sdk 可依赖内核、全包 LOC 预算、`process.platform` 收敛 |
| X-03 | 协议契约测试 | ✅ | `protocol.test.ts` / `transport.test.ts` / `sessions.test.ts`：initialize、版本校验、快照、审批首响、断线/后订阅 |
| X-04 | 插件一致性测试 | ✅ | SDK `runPluginConformanceTests`；官方插件 `official-plugins.test.ts` 全部通过 |
| X-05 | 安全清单 | ✅ | [knowledge/security.md](knowledge/security.md)：信任边界、admin、审批、网络/凭据、渲染层隔离与残留风险；M3-01 安全测试与双平台 CI 通过；M3-02 补充 `app://once`、textContent 与客户端扫描 |
| X-06 | 文档与决策记录 | ✅ | 新增 `docs/knowledge/`；architecture.md 已同步 3 处 M0 契约补充 |

### M0：内核闭环

| ID | 任务 | 状态 | 证据 / 说明 |
| --- | --- | --- | --- |
| M0-01 | 工程底座与包边界 | ✅ | npm workspaces；strict TS/ESM；`kernel` / `plugin-sdk` / `host` / `platform` / `cli` 骨架；`verify` 脚本；CI 双平台矩阵通过 |
| M0-02 | 内核契约 | ✅ | 消息、事件、Provider、Tool、Hook、Decision、ContextDraft、JSON Schema 子集；内核零 IO |
| M0-03 | 注册表与钩子总线 | ✅ | owner、暂存/提交/撤销、冲突检测、priority、`tool.before` fail-closed、`subscribe`、暂停 |
| M0-04 | 会话折叠与重放 | ✅ | durable 事件折叠、seq/status、半截 turn 修复、未知事件忽略、重放后继续对话 |
| M0-05 | 工具调度 | ✅ | schema 校验、白名单、权限聚合、审批、只读并行/写串行、超时竞速、截断、结构化错误 |
| M0-06 | 主循环与 Mock Provider | ✅ | 索引式流组装、工具 JSON 解析、maxSteps、abort、`turn.finished`；脚本化闭环测试 |
| M0-07 | CLI 内嵌宿主 | ✅ | `once chat` / `once run`、终端审批、内存发行版（mock / echo / demo_write / policy / prompt）；双平台 CI 冒烟通过 |
| M0-08 | 内核测试与门禁 | ✅ | 63 个测试通过；静态扫描接入 `npm run check`；内核零运行时依赖 |

### M0 退出清单

| 条件 | 状态 | 证据 |
| --- | --- | --- |
| Mock Provider 闭环在 macOS 与 Windows 跑通 | ✅ | 本地 macOS `npm run smoke` 通过；Windows 随 [CI run](https://github.com/onceccc/once-harness/actions/runs/46169242363) 的 `npm run verify` 通过 |
| 工具报错 / 拒绝 / 取消 / 步数 / 超时都不挂死 | ✅ | `packages/kernel/test/loop.test.ts`、`dispatch.test.ts` |
| 重放还原历史并修复半截 turn | ✅ | `packages/kernel/test/session.test.ts` |
| 白名单外工具被拒绝 | ✅ | `loop.test.ts`「白名单外的工具被拒绝」 |
| 内核无 `node:*`、无第三方依赖、无反向 import | ✅ | `npm run check` |
| CI 双平台绿 | ✅ | [run 46169242363](https://github.com/onceccc/once-harness/actions/runs/46169242363)：macOS 11s、Windows 32s，两个 job 全部通过 |

**阶段结论**：M0 阶段门已关闭——代码、测试、静态门禁与双平台 CI 全绿。

### M1：最小可用发行版（阶段门已关闭）

| ID | 任务 | 状态 | 证据 / 说明 |
| --- | --- | --- | --- |
| M1-01 | platform 包 | ✅ | shell 探测与回退、`killTree`、`resolveWithin` / `toLongPath`、EOL 保留、UTF-8；16 个平台测试；[CI run 46170152051](https://github.com/onceccc/once-harness/actions/runs/46170152051) 双平台通过 |
| M1-02 | Anthropic Provider | ✅ | Messages API SSE、工具/推理增量、usage、错误映射、abort；8 个录制夹具测试；[CI run](https://github.com/onceccc/once-harness/actions/runs/46174026780) 双平台通过；真实 API 实跑待密钥 |
| M1-03 | OpenAI 兼容 Provider | ✅ | Chat Completions SSE、工具调用、本地网关（含 DeepSeek）、`includeUsage`、error/abort；8 个录制夹具测试；[CI run](https://github.com/onceccc/once-harness/actions/runs/46174026780) 双平台通过；真实 DeepSeek 实跑通过 |
| M1-04 | 文件工具插件 | ✅ | read/write/edit/glob/grep；路径词法+realpath 防护、EOL/BOM、diff preview、大小/二进制上限；7 个测试；[CI run](https://github.com/onceccc/once-harness/actions/runs/46171422670) 双平台通过 |
| M1-05 | Shell 工具插件 | ✅ | 自动 shell、UTF-8、PowerShell 退出码映射、超时/取消终止进程树、cwd 防护、输出上限；7 个真实子进程测试；[CI run](https://github.com/onceccc/once-harness/actions/runs/46172719848) 双平台通过 |
| M1-06 | 默认策略插件 | ✅ | 只读放行/写入询问/高危拒绝、ask/allow/deny、按 sessionId 授权；6 个测试；[CI run](https://github.com/onceccc/once-harness/actions/runs/46172719848) 双平台通过 |
| M1-07 | 默认提示词插件 | ✅ | `ContextDraft.cwd` 契约补充；系统段/cwd/平台/instructions；移除后循环正常；3 个测试；[CI run](https://github.com/onceccc/once-harness/actions/runs/46173216343) 双平台通过 |
| M1-08 | 上下文预算插件 | ✅ | token 估算、阈值压缩视图、用户边界裁剪、工具成对、按 seq 缓存、transient 事件；日志不变；4 个测试；[CI run](https://github.com/onceccc/once-harness/actions/runs/46174026780) 双平台通过 |
| M1-09 | JSONL 存储与恢复 | ✅ | `plugins/store-jsonl`：append/load/list、单写者锁、stale 接管、崩溃半行容错、并发串行、store→replay；9 个测试；[CI run](https://github.com/onceccc/once-harness/actions/runs/46170254963) 双平台通过 |
| M1-10 | Host 配置与基础装载 | ✅ | 配置分层/信任边界/env 插值、manifest 校验与 ESM 装载、store 选择与 durable 落盘、resume；26 个 host 测试；[CI run](https://github.com/onceccc/once-harness/actions/runs/46170868154) 双平台通过 |
| M1-11 | CLI 审批与恢复体验 | ✅ | 文件配置/`--plugin`/`--no-config`/`--data-dir`/`--session`；默认发行版；session list/resume、历史摘要、resume+task；smoke 4 条；[CI run](https://github.com/onceccc/once-harness/actions/runs/46173216343) 双平台通过 |
| M1-12 | M1 端到端验收 | ✅ | 真实 fs/shell/policy/prompt/store/budget + 脚本化 Provider：读→改→跑测试、审批拒绝、截断 JSONL 半截修复、缺 fs 插件降级、压缩视图与恢复；4 个 e2e 测试；[CI run](https://github.com/onceccc/once-harness/actions/runs/46174026780) 双平台通过 |

### M1 退出清单

| 条件 | 状态 | 证据 |
| --- | --- | --- |
| 真实模型驱动「读取 → 修改 → 跑测试」 | ✅ | 2026-11-29 DeepSeek（`openai/deepseek-chat`，`https://api.deepseek.com`）：read_file → edit_file → shell(`node test.mjs`)，文件更新、测试退出 0、turn stop、9 条消息；密钥未落盘，临时 env 文件已删除 |
| 写入与命令默认审批；拒绝后模型继续 | ✅ | `e2e.test.ts` 拒绝用例、policy 测试 |
| 进程被杀后恢复，半截 turn 不失败 | ✅ | e2e 截断 JSONL 模拟崩溃窗口 + 内核半截修复；store 锁/stale 测试 |
| 长会话触发压缩视图，事件日志不变 | ✅ | context-budget 测试 + e2e |
| 缺少任意默认插件时退化不崩溃 | ✅ | e2e 缺少 fs 工具；host setup 失败隔离 |
| macOS 与 Windows CI 全绿 | ✅ | [run 46174026780](https://github.com/onceccc/once-harness/actions/runs/46174026780)：macOS 20s、Windows 55s，两个 job 全部通过 |

**阶段结论**：M1 阶段门已关闭——功能、测试、文档、双平台 CI 与真实模型闭环全部通过（真实模型使用 DeepSeek OpenAI 兼容接口）。按 roadmap 进入 M2-01。

### M2 退出清单

| 条件 | 状态 | 证据 |
| --- | --- | --- |
| 运行中禁用 tools-shell，下一轮工具列表变化；在途调用 wait/abort 结束 | ✅ | `m2-acceptance.test.ts` #1 |
| 运行中 reload Provider，下一轮使用新配置；活跃 turn 拒绝或明确中止 | ✅ | #3；`hotplug.test.ts` |
| 缺少协作插件时通过 `inspect()` 发现并降级，宿主/会话不受影响 | ✅ | #7 |
| 插件 setup 抛错/超时，宿主仍启动，状态含 failed/lastError | ✅ | #6；`host.test.ts` setup 超时 |
| MCP 工具与内置工具走同一注册、审批、审计路径 | ✅ | `mcp.test.ts` Host dispatch 审批用例 |
| SDK 一致性测试可被第三方插件直接使用 | ✅ | `sdk.test.ts`；`official-plugins.test.ts` |
| 插件 API、事件、JSON-RPC 方法冻结；后续只增不改 | ✅ | `API_VERSION=1`、`PROTOCOL_VERSION=1`；architecture §11 |

### M2：运行时插件系统

| ID | 任务 | 状态 | 证据 / 说明 |
| --- | --- | --- | --- |
| M2-01 | 插件生命周期与 drain | ✅ | 状态机、setup/dispose 超时、迟到注册隔离、在途 tool/provider/command/hook 计数、drain wait/abort、store flush/force、`plugins.changed`；13 个新测试；[CI run 46179798685](https://github.com/onceccc/once-harness/actions/runs/46179798685) 双平台通过 |
| M2-02 | 热启停与 reload | ✅ | `enablePlugin`/`disablePlugin`/`reloadPlugin`、活跃 turn 拒绝与 force 中止、ESM mtime 刷新、store reload；7 个新测试；[CI run 46179798685](https://github.com/onceccc/once-harness/actions/runs/46179798685) 双平台通过 |
| M2-03 | 插件管理协议 | ✅ | 新增 `@once/protocol`：JSON-RPC 信封、initialize/admin、plugin.list/enable/disable/reload、`plugins.changed` 通知；install/remove/config.set 返回结构化未支持错误；7 个测试；[CI run 46179798685](https://github.com/onceccc/once-harness/actions/runs/46179798685) 双平台通过 |
| M2-04 | WS 守护进程与 attach | ✅ | `createWsServer`（127.0.0.1 + token + Origin + endpoint 0600 + 单写者）、`ProtocolClient`、CLI `serve`/`attach`；5 个传输测试 + CLI 参数与真实子进程冒烟；[CI run 46181024642](https://github.com/onceccc/once-harness/actions/runs/46181024642) 双平台通过 |
| M2-05 | 会话订阅与审批路由 | ✅ | `session.*`/`turn.*`/`tools.list`/`command.invoke`、事件只推订阅者、快照 `pendingApproval`、审批广播首响获胜/全断开拒绝、WS 审批回包；6 个订阅测试 + 1 个 WS 审批测试；[CI run 46182044411](https://github.com/onceccc/once-harness/actions/runs/46182044411) 双平台通过 |
| M2-06 | 配置信任与安装边界 | ✅ | npm 参数数组安装/删除、`<dataDir>/plugins` package-lock、内置插件不可删、`PluginStatus.builtin`、`config.set` → `requiresReload`；4 个新测试；[CI run 46182697086](https://github.com/onceccc/once-harness/actions/runs/46182697086) 双平台通过 |
| M2-07 | Plugin SDK 与一致性测试 | ✅ | `createTestKernel` / `createEchoProvider`、`runPluginConformanceTests`（清单/setup/钩子取消/dispose/卸载/冲突）；6 个测试；[CI run 46183182226](https://github.com/onceccc/once-harness/actions/runs/46183182226) 双平台通过 |
| M2-08 | MCP Bridge | ✅ | 新增 `@once/plugin-mcp-bridge`：stdio JSON-RPC、initialize/tools.list/tools.call、注解映射、审批复用、reload 重新 spawn、`killTree` 清理；4 个测试；[CI run 46183684708](https://github.com/onceccc/once-harness/actions/runs/46183684708) 双平台通过 |
| M2-09 | CLI 插件命令 | ✅ | `once plugin list/add/remove/enable/disable/reload`；优先连运行中宿主，否则一次嵌入式宿主；`--force`；args 测试 + smoke + 本地真实子进程验证；[CI run 46184162030](https://github.com/onceccc/once-harness/actions/runs/46184162030) 双平台通过 |
| M2-10 | 热插拔验收套件 | ✅ | `m2-acceptance.test.ts` 覆盖 architecture §14 十条；官方插件通过 SDK 一致性测试；[CI run 46184844274](https://github.com/onceccc/once-harness/actions/runs/46184844274) 双平台通过 |

### M3：桌面与分发

| ID | 任务 | 状态 | 证据 / 说明 |
| --- | --- | --- | --- |
| M3-01 | Electron 薄壳与宿主监管 | ✅ | 新增 `@once/desktop`：Electron main + `utilityProcess` 宿主、CJS→ESM 引导、就绪握手、崩溃重启/退避/failed、渲染层沙箱与 CSP、最小 preload；13 个桌面测试；真实 Electron 冒烟（pid 切换、重连、endpoint 清理）；[CI run 46220762618](https://github.com/onceccc/once-harness/actions/runs/46220762618) 双平台通过 |
| M3-02 | 对话客户端 | ✅ | `app://once` 安全加载；会话列表/新建/resume、流式文本与推理、工具卡、审批 diff（once/session/拒绝）、插件状态、seq 去重与断线快照恢复；新增 15 个客户端测试；Electron UI 冒烟覆盖 echo 轮次、审批与崩溃恢复；[CI run 46221924479](https://github.com/onceccc/once-harness/actions/runs/46221924479) 双平台通过 |
| M3-03 | 桌面打包 | ✅ | workspace 依赖物化 staging、electron-builder + asar/unpack、图标、dmg/NSIS、`app.asar.unpacked` 宿主路径；本机 packaged 与 DMG 安装冒烟通过；[CI run 46222712065](https://github.com/onceccc/once-harness/actions/runs/46222712065) 双平台打包 + 安装冒烟通过 |
| M3-04 | 签名与公证 | 🟡 | `hardenedRuntime`/`notarize: true`、release-sign 工作流、`check-signing-env`、`report-signature`（codesign/stapler/spctl/Authenticode，`--require-signed`）；常规 CI 明确报告 unsigned。**2026-11-29 决策：不采购证书（D-17），保持 unsigned 降级；该项作为外部依赖保留，不再阻塞后续** |
| M3-05 | 桌面端到端 | ✅ | 开发态与安装包共用 `--smoke` 全流程：启动、新建会话、echo 工具、审批允许、审批拒绝后继续、第二会话与切换、SIGKILL 重启、两会话恢复；本机 DMG 安装冒烟通过；[CI run 46224712802](https://github.com/onceccc/once-harness/actions/runs/46224712802) 双平台安装包端到端通过 |
| M3-06 | 发布流水线 | ✅ | `v0.3.0` tag 复跑（[run 46233658580](https://github.com/onceccc/once-harness/actions/runs/46233658580)）：双平台 verify/打包/安装冒烟与最后的 `draft release` job 全部成功，[draft release](https://github.com/onceccc/once-harness/releases/tag/v0.3.0) 由流水线自动创建，含 dmg/NSIS setup/`SHA256SUMS.txt`（3 个资产）；此前修复的产物扁平化与空签名变量问题在生产路径上验证通过。此前三次 tag 运行的阻塞与修复过程见 §3 M3-06 |
| M3-07 | 用户文档 | ✅ | 新增 `docs/user-guide.md`：安装/校验、首次使用、真实模型配置（Anthropic/OpenAI/DeepSeek）、工作目录、插件安装/启停、数据与隐私、排障、已知限制；同时修复用户级 `cwd` 被忽略的问题并新增测试；[CI run 46226004996](https://github.com/onceccc/once-harness/actions/runs/46226004996) 双平台通过 |

### M3 退出清单

| 条件 | 状态 | 证据 |
| --- | --- | --- |
| dmg 与 NSIS 安装后可直接启动，首次配置可完成 | ✅ | [CI run 46224712802](https://github.com/onceccc/once-harness/actions/runs/46224712802) 安装包端到端；[user-guide.md](user-guide.md) 首次配置 |
| 界面所有业务动作都通过协议完成，renderer 无 Node 能力 | ✅ | `client-protocol.test.ts`、`security.test.ts`、Electron smoke（`require`/`module` 为 undefined、`app://once`） |
| 宿主崩溃后 main 能重启，客户端重连拿到快照，会话可恢复 | ✅ | `host-process.test.ts`、M3-05 两会话 SIGKILL 重启恢复 |
| 安装包与 release 产物可复现，签名状态明确 | ✅ | tag `v0.3.0` 双平台 package + 安装冒烟通过；[draft release](https://github.com/onceccc/once-harness/releases/tag/v0.3.0) 含 dmg/setup/`SHA256SUMS.txt`，由 release 流水线自动创建（[run 46233658580](https://github.com/onceccc/once-harness/actions/runs/46233658580)）；release notes 明确标注 unsigned |
| 用户文档覆盖安装、插件管理、排障 | ✅ | [user-guide.md](user-guide.md) 第 1/4/6 节 |

**阶段结论**：M3 阶段门已关闭——tag `v0.3.0`、draft release、安装端到端、用户文档与安全清单均有证据，且发布流水线已端到端跑通（含自动 draft release）。唯一未关闭的是 M3-04 真实签名/公证，受证书 secrets 阻塞；其流水线、验证脚本与降级路径均已完成。

### M4：可选增强

| ID | 任务 | 状态 | 证据 / 说明 |
| --- | --- | --- | --- |
| M4-01 | 钥匙串 | ✅ | `@once/platform` keychain（macOS `security` / Windows `PasswordVault`）、宿主 `${keychain:NAME}` 插值（缺失回退 env 并告警）、CLI `once keychain set/get/delete`、`config.get` 凭据脱敏；新增 8 个测试；[run 46241586882](https://github.com/onceccc/once-harness/actions/runs/46241586882)：macOS 1m24s、Windows 3m29s（含 Windows `PasswordVault` 真实往返、打包与安装冒烟） |
| M4-02 | 自动更新 | ⬜ | **按 D-17 暂缓**：macOS 自动更新要求签名构建；无证书前不实现，避免提供不安全的更新链路 |
| M4-03 | 插件进程隔离 | ✅ | `@once/plugin-sidecar`：子进程 + NDJSON 协议代理工具/Provider/命令/钩子/事件；能力开关与环境变量白名单；崩溃只影响该插件；内核契约不变；新增 7 个测试；[run 46253237207](https://github.com/onceccc/once-harness/actions/runs/46253237207)：macOS 1m58s、Windows 2m45s，CodeQL 通过 |
| M4-04 | 模型摘要压缩 | ✅ | `context-budget` 增加可替换 `Summarizer`：`createModelSummarizer` 经 `PluginContext.resolveProvider` 调用当前 Provider；输入/输出/超时/每会话调用次数上限；失败回退提取式；缓存键含引擎；新增 6 个测试；[run 46251716507](https://github.com/onceccc/once-harness/actions/runs/46251716507)：macOS 2m13s、Windows 2m47s，CodeQL 通过 |
| M4-05 | 审计导出与可选遥测 | ✅ | 新增 `@once/plugin-audit-export`：本地 JSONL、redacted/metadata 模式、字段名与凭据形态脱敏、默认关闭、无网络；新增 6 个测试；[run 46249126679](https://github.com/onceccc/once-harness/actions/runs/46249126679)：macOS 2m18s、Windows 3m17s，CodeQL 通过 |
| M4-06 | 性能与边界加固 | ✅ | glob/grep 遍历上限、grep 正则/行长度上限、Windows `toLongPath`、UTF-16 明确报错、shell stdout+stderr 合计上限与 `StringDecoder`；新增 5 个测试；[run 46245490948](https://github.com/onceccc/once-harness/actions/runs/46245490948)：macOS 1m24s、Windows 3m23s（含打包与安装冒烟） |

**阶段结论**：M4 除 M4-02 外全部完成并合并。M4-02 与 M3-04 的真实签名同受证书阻塞，按 architecture D-17 暂缓，不阻塞 v1；如后续采购证书，按 signing.md 恢复。

### M5：客户端 UI 插件平面（Phase 1 已实现）

| ID | 任务 | 状态 | 证据 / 说明 |
| --- | --- | --- | --- |
| M5-01 | UI shell + 内置 workbench 插件包 | ✅ | `client/app.ts` 只管协议/折叠/审批/动作；契约在 `@once/ui-sdk`；默认 workbench、模板与样式在 `plugins/ui-default`；桌面仅保留白名单与 `/ui-plugins/...` 资产路由 |
| M5-02 | 渲染器注册表 | ✅ | `@once/ui-sdk` 定义接口；`plugins/ui-default/src/registry.ts` 实现 entry kind、优先级、异常回退、注销；`UiState.session` 同时提供保序 `messages` 与派生 `timeline` |
| M5-03 | 内置布局变体与选择 | ⬜ | 多个内置 workbench / 渲染变体；配置选择与失败回退 |
| M5-04 | 第三方 UI 插件加载 | 🟡 | Phase 1 已有 `app://once/ui-plugins/<id>/...` 资产路由与内置白名单；待补用户目录 `harness.ui` 扫描、`realpath` 校验、UI-only 插件生命周期 |
| M5-05 | 第三方 UI 隔离与信任 | ⬜ | 独立 origin/独立文档 + 序列化桥；审批/密钥界面策略；一致性测试与坏插件冒烟 |

Phase 1 退出条件满足：内置 workbench 可替换、模板失败不 brick、无 workbench 时审批按拒绝兜底、desktop 测试与 Electron 冒烟通过。第三方 UI 在 M5-05 前不开放。

---

## 2. 验证记录

本地环境：macOS 23.5.0、Node v24.19.0、npm 11.17.0，日期 2026-11-28；CI 双平台验证日期 2026-11-29。

| 命令 | 结果 |
| --- | --- |
| `npm install` | ✅ 8 个包（TypeScript / @types/node） |
| `npm run typecheck` | ✅ 无错误 |
| `npm run build` | ✅ 13 个 workspace 产物 |
| `npm run check` | ✅ kernel 2487/2500、host 2034/2100、protocol 1613/1800、plugin-sdk 346/400、cli 868/900、desktop-client 1633/1700、desktop-main 1198/1300、platform 554/650；插件：store 286、tools-fs 771、tools-shell 291、policy 98、prompt 33、anthropic 387、openai 391、context-budget 474、mcp-bridge 371、audit-export 177、sidecar 1065/1200（XL 例外）；无违规 import；protocol 仅依赖 host/ws 且仅 cli/desktop 可依赖；桌面渲染层安全扫描与打包配置门禁通过；知识库覆盖 17 个包 |
| `npm test` | ✅ 292 / 292 通过（kernel 57、host 62、protocol 21、plugin-sdk 7、cli 11、platform 21、store 9、tools-fs 10、tools-shell 9、policy 8、prompt 3、anthropic 8、openai 8、context-budget 9、mcp-bridge 5、audit-export 6、sidecar 7、desktop 31） |
| `npm run smoke` | ✅ echo 闭环、`--yes` 审批放行路径、session list/resume |
| GitHub Actions [run 46241586882](https://github.com/onceccc/once-harness/actions/runs/46241586882) | ✅ M4-01 双平台 verify + 打包 + 安装冒烟通过（macOS 1m24s、Windows 3m29s；Windows 真实钥匙串往返通过） |
| 钥匙串单测 | ✅ 5 / 5：macOS `security -i` stdin 写入、Windows PasswordVault base64 脚本、回读校验、非法输入、真实系统往返（本机 macOS） |
| `once keychain` 实跑 | ✅ set（stdin）→ get → delete → missing get 退出码 1；条目不在 argv/历史中 |
| `${keychain:NAME}` 实跑 | ✅ 真实钥匙串命中解析；删除后回退 env 并产生「回退到环境变量」告警 |
| 工具边界测试 | ✅ tools-fs：UTF-16 报错、glob 扫描上限、grep 超长正则/超长行；tools-shell：stdout+stderr 合计上限、多字节跨 chunk 无 U+FFFD |
| 审计导出测试 | ✅ 6 / 6：字段名/凭据形态脱敏、默认关闭、不建目录、redacted/transient、metadata 不含内容、写失败只告警一次 |
| 模型摘要测试 | ✅ context-budget 9 / 9（含模型摘要器、失败回退、缓存与调用上限）；kernel 新增 `resolveProvider` 只读解析测试 |
| 进程隔离测试 | ✅ 7 / 7（真实子进程）：工具/Provider/命令/钩子/事件代理、能力拒绝、崩溃隔离、父→子事件 |
| GitHub Actions [run 46253237207](https://github.com/onceccc/once-harness/actions/runs/46253237207) | ✅ M4-03 双平台 verify + 打包 + 安装冒烟通过（macOS 1m58s、Windows 2m45s） |
| GitHub Actions [run 46251716507](https://github.com/onceccc/once-harness/actions/runs/46251716507) | ✅ M4-04 双平台 verify + 打包 + 安装冒烟通过（macOS 2m13s、Windows 2m47s） |
| GitHub Actions [run 46249126679](https://github.com/onceccc/once-harness/actions/runs/46249126679) | ✅ M4-05 双平台 verify + 打包 + 安装冒烟通过（macOS 2m18s、Windows 3m17s），CodeQL 无新增告警 |
| GitHub Actions [run 46245490948](https://github.com/onceccc/once-harness/actions/runs/46245490948) | ✅ M4-06 双平台 verify + 打包 + 安装冒烟通过（macOS 1m24s、Windows 3m23s） |
| `npm run smoke:desktop` | ✅ 本机 Electron 45.5.0 + `app://once`：两会话（12 + 4 条消息）、echo 工具、审批允许、审批拒绝后继续（工具卡 error）、列表切换、SIGKILL 后重启恢复当前会话并切换到另一会话、退出清理 endpoint |
| `npm run smoke:packaged` | ✅ 打包后的 `once.app`：asar 存在、utilityProcess 从 `app.asar.unpacked` 启动、完整 UI 冒烟通过、退出清理 endpoint |
| `npm run smoke:installer`（macOS） | ✅ 构建 `once-0.0.0-x64.dmg`，`hdiutil` 挂载后直接运行 `once.app`，完整 M3-05 端到端通过并卸载 |
| `npm run report:signature`（unsigned） | ✅ 明确输出 `signature: unsigned`、verify fail、未 staple、Gatekeeper rejected；退出 0 仅报告 |
| `check-signing-env.mjs mac`（无 secrets） | ✅ 列出 CSC_LINK / CSC_KEY_PASSWORD / APPLE_* 缺失，退出 1 |
| `release-notes.mjs` / `checksums.mjs` | ✅ 临时产物目录：unsigned 说明、上一 tag 变更、产物清单、SHA256SUMS 正常生成 |
| `ONCE_DESKTOP_VERSION=v0.3.0` staging | ✅ staged package.json 版本为 0.3.0，产物按 0.3.0 命名 |
| 用户级 `cwd` 配置 | ✅ `config.test.ts`：用户 cwd 作为默认工作目录；显式 overrides 优先；项目 cwd 忽略并告警 |
| 用户文档 | ✅ `docs/user-guide.md`：安装、模型配置、插件、数据、排障与限制；README/operations 已链接 |
| 发布脚本测试 | ✅ `release-scripts.test.ts`：signed/unsigned notes、产物清单、SHA256SUMS 稳定性 |
| 会话列表落盘竞态 | ✅ `client-state.test.ts` 合并摘要用例；连续 3 次桌面 smoke 通过 |
| `npm run smoke:real` | ✅ DeepSeek `openai/deepseek-chat`：读→改→`node test.mjs`；退出 0、文件更新、turn stop、9 条消息 |
| 平台单测 | ✅ 16 / 16：shell 探测/回退、进程树终止、路径、EOL、UTF-8 |
| 存储测试 | ✅ 9 / 9：往返、锁、stale 接管、半行容错、并发、插件卸载、重放 |
| GitHub Actions [run 46170254963](https://github.com/onceccc/once-harness/actions/runs/46170254963) | ✅ M1-09 双平台 `npm run verify` 通过 |
| GitHub Actions [run 46170868154](https://github.com/onceccc/once-harness/actions/runs/46170868154) | ✅ M1-10 双平台 `npm run verify` 通过 |
| GitHub Actions [run 46173216343](https://github.com/onceccc/once-harness/actions/runs/46173216343) | ✅ M1-07/M1-11 双平台 `npm run verify` 通过 |
| GitHub Actions [run 46174026780](https://github.com/onceccc/once-harness/actions/runs/46174026780) | ✅ Provider/预算/端到端双平台 `npm run verify` 通过（macOS 20s、Windows 55s） |
| GitHub Actions [run 46179798685](https://github.com/onceccc/once-harness/actions/runs/46179798685) | ✅ M2-01..M2-03 双平台 `npm run verify` 通过（macOS 18s、Windows 1m15s） |
| GitHub Actions [run 46181024642](https://github.com/onceccc/once-harness/actions/runs/46181024642) | ✅ M2-04 双平台 `npm run verify` 通过（macOS 18s、Windows 通过） |
| GitHub Actions [run 46182044411](https://github.com/onceccc/once-harness/actions/runs/46182044411) | ✅ M2-05 双平台 `npm run verify` 通过（macOS 与 Windows 均通过） |
| GitHub Actions [run 46182697086](https://github.com/onceccc/once-harness/actions/runs/46182697086) | ✅ M2-06 双平台 `npm run verify` 通过（macOS 与 Windows 均通过） |
| GitHub Actions [run 46183182226](https://github.com/onceccc/once-harness/actions/runs/46183182226) | ✅ M2-07 双平台 `npm run verify` 通过（macOS 与 Windows 均通过） |
| GitHub Actions [run 46183684708](https://github.com/onceccc/once-harness/actions/runs/46183684708) | ✅ M2-08 双平台 `npm run verify` 通过（macOS 与 Windows 均通过） |
| GitHub Actions [run 46184162030](https://github.com/onceccc/once-harness/actions/runs/46184162030) | ✅ M2-09 双平台 `npm run verify` 通过（macOS 与 Windows 均通过） |
| GitHub Actions [run 46184844274](https://github.com/onceccc/once-harness/actions/runs/46184844274) | ✅ M2-10 双平台 `npm run verify` 通过（macOS 与 Windows 均通过） |
| GitHub Actions [run 46220762618](https://github.com/onceccc/once-harness/actions/runs/46220762618) | ✅ M3-01 双平台 `npm run verify` 通过（macOS 35s、Windows 1m29s；含真实 Electron 冒烟） |
| GitHub Actions [run 46221924479](https://github.com/onceccc/once-harness/actions/runs/46221924479) | ✅ M3-02 双平台 `npm run verify` 通过（macOS 26s、Windows 1m21s；含完整 UI 冒烟） |
| GitHub Actions [run 46222712065](https://github.com/onceccc/once-harness/actions/runs/46222712065) | ✅ M3-03 双平台 verify + 打包 + 安装冒烟通过（macOS 1m21s、Windows 3m14s） |
| GitHub Actions [run 46224712802](https://github.com/onceccc/once-harness/actions/runs/46224712802) | ✅ M3-05 双平台 verify + 打包 + 安装包端到端通过（macOS 1m18s、Windows 3m29s） |
| GitHub Actions [run 46226004996](https://github.com/onceccc/once-harness/actions/runs/46226004996) | ✅ M3-07 双平台 verify + 打包 + 安装冒烟通过（含用户级 cwd） |
| GitHub Actions [run 46233658580](https://github.com/onceccc/once-harness/actions/runs/46233658580) | ✅ `v0.3.0` release 流水线端到端：双平台 verify + 打包 + 安装冒烟 + `draft release` job 成功，draft 含 dmg/setup/`SHA256SUMS.txt` |
| M2-01 生命周期测试 | ✅ 13 / 13：在途操作计数/wait/abort、Provider/工具/命令中止、drain wait/abort、dispose 超时/抛错、迟到注册、store force、`plugins.changed` |
| M2-02 热启停测试 | ✅ 7 / 7：disable/enable、reload 重新 setup、活跃 turn 拒绝与 force 中止、ESM mtime 刷新、store reload、reload 失败隔离、未知插件 |
| M2-03 协议测试 | ✅ 7 / 7：initialize/版本/重复初始化、未初始化拦截、admin 门禁、plugin.*、install/remove/config.set 未支持、`plugins.changed`、非法信封 |
| M2-04 传输测试 | ✅ 5 / 5：endpoint 0600、token/Origin、WS initialize + plugin.*、通知推送、同目录第二宿主拒绝 |
| CLI serve/attach 冒烟 | ✅ `serve` 写入 endpoint；`attach` 完成 initialize 并打印插件/能力；退出后 endpoint 删除 |
| M2-05 会话/审批测试 | ✅ 7 / 7：订阅快照/事件 seq、unsubscribe、turn.cancel、tools/command、首响获胜、无客户端/断开拒绝、pendingApproval、WS 审批回包 |
| M2-06 安装/配置测试 | ✅ 4 / 4：npm 参数数组与 lockfile、安装/删除、builtin 保护、非法说明符、config.set 与 reload、协议 install/remove |
| M2-07 SDK 测试 | ✅ 6 / 6：definePlugin、createTestKernel 回显/注入/loadPlugin、一致性测试通过、setup 冲突、清单不兼容 |
| M2-08 MCP 测试 | ✅ 4 / 4：tools 发现/调用、注解映射、结果映射、卸载/reload 子进程清理、缺 command |
| M2-09 CLI 插件命令 | ✅ 参数/--force 测试；smoke `plugin list`；本地 serve + disable/list/enable 真实子进程验证 |
| M2-10 验收套件 | ✅ 10 / 10：热禁用/启用/重载、策略替换、压缩插拔、崩溃隔离、无硬依赖、存储切换、中断恢复、单写者 |
| M3-01 监管测试 | ✅ 8 / 8：握手、非本机 endpoint 拒绝、崩溃重启与退避、error/超时、连续失败 failed、stop/强制终止、等待重启时 stop |
| M3-01 宿主集成测试 | ✅ 1 / 1：真实宿主子进程 initialize、turn 提交、JSONL 落盘、SIGKILL 后重启、session.list/resume、endpoint 删除 |
| M3-01 安全测试 | ✅ 4 / 4：窗口无 Node/沙箱/上下文隔离、导航与新窗口拒绝、严格 CSP、preload 最小面 |
| M3-02 客户端状态测试 | ✅ 8 / 8：事件折叠（user/tool 消息）、seq 去重、工具卡回填、拒绝/中断、审批快照、diff/JSON/标题 |
| M3-02 客户端协议测试 | ✅ 7 / 7：token query、initialize、请求/通知/服务端请求、超时、关闭、错误响应、未知方法 |
| M3-02 UI 冒烟 | ✅ 真实 Electron：新建会话、echo 工具卡、审批 diff、允许后继续、杀宿主重启后消息与会话列表恢复 |
| M3-05 端到端 | ✅ 两会话、允许/拒绝、切换、SIGKILL 重启、两会话恢复；开发态与安装包共用同一流程 |
| X-04 官方插件一致性 | ✅ 9 个官方插件（含默认/自定义预算）全部通过 `runPluginConformanceTests` |
| MCP 审批路径 | ✅ MCP echo 经 Host dispatch，触发审批并回灌 `echo:hi` |
| 文件工具测试 | ✅ 7 / 7：读写改、路径防护、EOL/BOM、glob/grep |
| Shell / 策略测试 | ✅ 13 / 13：真实命令、UTF-8、退出码、超时、会话授权、高危命令 |
| CLI 冒烟 | ✅ 4 条：闭环、写入放行、session list、session resume 继续对话 |
| 宿主配置/装载测试 | ✅ 32 / 32：分层/信任、env、semver、manifest、store 落盘/resume、双写者、M1 端到端 |
| Provider / 预算测试 | ✅ 20 / 20：Anthropic/OpenAI 流式协议与错误、DeepSeek 兼容开关、压缩阈值/缓存 |
| GitHub Actions [run 46170152051](https://github.com/onceccc/once-harness/actions/runs/46170152051) | ✅ M1-01 双平台 `npm run verify` 通过（macOS 13s、Windows 53s） |
| `npm run verify` | ✅ 上述串联 |
| GitHub Actions [run 46169242363](https://github.com/onceccc/once-harness/actions/runs/46169242363) | ✅ macOS 11s、Windows 32s，两个 job 均通过 |
| GitHub Actions [run 46169591939](https://github.com/onceccc/once-harness/actions/runs/46169591939) | ✅ actions 升级至 v7 后，macOS 10s、Windows 通过，弃用提示消失 |

CI 验证结论：macOS 与 Windows 均执行 `npm ci && npm run verify` 并通过，路径、编码与测试收集在 Windows 上未出现差异。actions 已升级到 `checkout@v7` / `setup-node@v7`（[run 46169591939](https://github.com/onceccc/once-harness/actions/runs/46169591939) 验证通过），Node 20 弃用提示消失。

---

## 3. 本次实现内容

### 包与边界

```text
packages/kernel       纯内核（16 个源文件，零 IO、零运行时依赖）
packages/plugin-sdk   definePlugin + 内核契约 re-export
packages/host         createHost、配置/日志、插件生命周期与 drain、M0 内存发行版
packages/protocol     JSON-RPC 2.0、initialize/admin、插件管理、WS、会话订阅与审批路由
packages/platform     shell / killTree / 路径 / EOL / UTF-8（M1-01 完成）
apps/cli              once chat / once run、终端审批、事件渲染
apps/desktop          Electron 薄壳、utilityProcess 宿主监管、沙箱渲染层（M3-01）
scripts               测试收集、静态门禁、知识库门禁、CLI / Electron 冒烟
```

- 依赖方向：`cli → host → kernel`，`host/demo → kernel`，`plugin-sdk → kernel`；内核不 import 任何上层包。
- 内核不写文件、不读环境变量、不使用 `process`；ID、时间、日志、审批均由宿主注入。

### 内核

- 消息与内容块、durable/transient 事件信封、Provider 增量协议、Tool/Preview、8 个钩子。
- 注册表：owner 标记、暂存区、原子提交、冲突即整体失败、撤销、暂停。
- 调度：校验 → 权限聚合 → 审批 → 只读并行/写串行 → 超时竞速 → 截断 → `tool.after`。
- 循环：`context.build` → Provider 流 → assistant 提交 → 工具 → 回灌；终止原因 stop / max_steps / aborted / error。
- 会话：durable 事件折叠、seq 单调、半截 turn 修复为 `isError` 结果、重放后继续对话。
- 插件：`createPluginContext` 开启三处（registry / hooks / events）暂存，`commitPlugin` 原子提交，`revokePlugin` 撤销并执行 `onDispose`（反序）；`PluginOperations` 让宿主按 owner 等待/中止在途操作。

### 宿主与 CLI

- 插件逐个装载：setup 超时（默认 5s）、异常、注册冲突都只让该插件 `failed`，宿主继续启动。
- 演示发行版：`mock` Provider（脚本化调用 echo 或 demo_write）、echo（只读）、demo_write（需审批、带 diff preview、不落盘）、ask/allow/deny 策略、静态提示词。
- CLI：流式文本、工具卡片式输出、终端审批（`y` 本次 / `s` 本会话 / `N` 拒绝）、`--yes` 只切换策略配置。
- 退出码：0 正常结束，1 执行错误，2 参数错误，130 取消。

### M1-01 platform（2026-11-29）

- `shell.ts`：`detectShell`（macOS `$SHELL` → zsh → bash → sh；Windows pwsh → powershell → cmd）、`findExecutable`（PATH/PATHEXT，不启动子进程）、`buildShellInvocation`、`utf8ShellCommand`（cmd `chcp 65001`；PowerShell 设置输出编码）。
- `kill.ts`：`killTree`（POSIX 进程组 `kill(-pid)`，失败回退单进程；Windows `taskkill /PID /T /F`）、`isProcessAlive`；已退出进程视为成功。
- `path.ts`：`resolveWithin` 词法逃逸防护（`PathEscapeError`）、`toLongPath`（Windows `\\?\` 与 UNC）。
- `eol.ts`：`detectEol` / `normalizeToEol` / `preserveEol`，编辑保留原文件换行。
- `encoding.ts`：严格/宽容 UTF-8 解码、编码、`utf8Env`（不修改调用方对象）。
- 静态门禁扩展到 platform / host / cli 的体量预算。

### M1-09 JSONL 存储（2026-11-29）

- `plugins/store-jsonl`：`SessionStore` 实现（init/append/load/list/close）。
- 原子锁：临时文件 + 硬链接创建，token + pid；stale 接管用 takeover 边车互斥；关闭只释放自己的锁。
- 崩溃容错：容忍末尾半行；并发 append 串行；非法 sessionId 拒绝。
- 插件封装：`ctx.registerStore` + `onDispose(close)`；配置 `root` 或 `ctx.dataDir`。
- 测试覆盖 store→`harness.replaySession` 恢复。

### M1-10 Host 配置与基础装载（2026-11-29）

- 配置分层：用户 `~/.once/config.json` < 项目 `.once/config.json` < CLI；字段校验、`${env:VAR}` 插值（缺失只报变量名）。
- 信任边界：项目只能收紧插件子集、选择已声明 store、覆盖 model/limits；新增包/本地路径/未声明 store 忽略并告警；M1 忽略项目 `pluginsConfig`（待 M2-06 收紧 schema）。
- 插件装载：`import.meta.resolve` / 本地路径解析、`package.json.harness` 校验（apiVersion=1、main、platforms、requires.harness）、skipped/failed 状态、setup 超时与原子提交。
- Store：`config.store` 选择与 owner 校验、自动注入 `<dataDir>` 根、init 失败硬失败并清理、durable 事件批量落盘、`flush`、`resumeSession`、`listSessions`。
- 内核增量：`API_VERSION = 1`、`Registry.getStoreOwner()`。
- CLI 暂以 `configFiles: false` 运行演示发行版，配置接入留到 M1-11。

### M2-01 插件生命周期与 drain（2026-11-29）

- 内核新增 `PluginOperations`：按 owner/kind 统计在途 tool/provider/command/hook，提供 `abort`、`wait`（可按类型过滤，超时返回 false）与 `revoke`；`harness.operations` 暴露给宿主。
- 内核在 `dispatch.executeTool`、`loop` 的 Provider 流、`harness.invokeCommand`、`HookBus` 四处登记操作；插件 abort 时工具回灌 `[aborted]`、Provider 流使 turn 结束为 `aborted`、命令抛 `HarnessError('aborted')`、钩子不阻塞卸载。
- 注册表新增 `resolveToolWithOwner` / `resolveCommandWithOwner`，`resolveProvider` 返回值增加 `owner`。
- `revokePlugin(id, { timeoutMs })` 为 `onDispose` 清理设置上限；超时后仍强制撤销注册表、钩子、事件与在途操作。
- 宿主新增 `PluginLifecycle` 状态机：`discovered → loading → active → draining → unloaded`，失败 `failed`；支持按插件覆写 setup/drain/dispose 三个超时。
- setup 超时后迟到的注册被撤销并告警；drain 支持 `wait`/`abort`，wait 超时自动转 abort；dispose 超时记录疑似资源泄漏后强制撤销。
- store 特例：有活跃会话默认拒绝；`force` 先 flush/cancel persister 再关闭，之后 `hasStore()` / `resume` / `list` 明确不可用，已有会话继续在内存中。
- 新增宿主级 transient 事件 `plugins.changed`（`sessionId: ''`），携带状态、`lastError` 与当前工具/Provider/命令名；激活、失败、draining、unloaded 时推送。
- Host API 新增 `drainPlugin(id, { mode, timeoutMs, force })` 与 `liveSessionIds()`。

### M2-02 热启停与 reload（2026-11-29）

- 宿主保存每个插件的首次装载来源：对象插件（inline）或包/路径 spec；`PluginLifecycle.activate` 支持 `reuse` 复用 `unloaded/failed/skipped` 记录。
- `disablePlugin` = drain；`enablePlugin` 重新 setup 并恢复能力；`reloadPlugin` = drain + 重新装载。
- reload 默认拒绝：活跃 turn 非空或插件有在途操作时抛 `PluginLifecycleError('plugin_busy')`；`force` 先 `cancelTurn` 中止全部活跃 turn，再以 abort 模式 drain。
- `loadPluginModule` 新增 `cacheBust`：入口 URL 附加 `?v=<mtime>`，文件修改后 reload 不命中旧 ESM 缓存。
- store reload 沿用 store 特例：无会话时 flush/关闭后重新 `init` 并接回 persister；有会话默认拒绝，`force` 可重载。
- reload 的 setup 失败进入 `failed`，记录 `lastError`，记录仍可再次 enable/reload；其他插件不受影响。
- 内核新增 `harness.activeTurnIds()` 作为 reload 策略依据。

### M2-03 插件管理协议（2026-11-29）

- 新增 workspace 包 `@once/protocol`（依赖仅 `@once/host`），静态门禁新增 protocol 体量预算与依赖方向检查（host/kernel 不得 import protocol）。
- `jsonrpc.ts`：JSON-RPC 2.0 信封、参数校验、标准/应用错误码。
- `connection.ts`：每连接 `initialize` 状态、`protocolVersion` 校验、capabilities 与 admin 门禁；未初始化调用被拒绝。
- `methods.ts`：`plugin.list`、`plugin.enable/disable/reload` 调用宿主生命周期；`config.get` 可用；`plugin.install/remove` 与 `config.set` 返回结构化 `unsupported`，留给 M2-06；`session.*`/`turn.*` 等在 M2-04/05 接入。
- `server.ts`：`createProtocolServer(host)` 与 `plugins.changed` JSON-RPC 通知扇出。
- 结果类型包含 `plugins` 与全局 `capabilities`（tools/providers/commands），客户端无需访问内核对象。

### M2-04 WS 守护进程与 attach（2026-11-29）

- `@once/protocol` 新增 `ws` 依赖（host 仍零第三方依赖），协议包预算调整为 1400 行。
- `ws.ts`：`WebSocketServer` 只监听 127.0.0.1，默认随机端口；握手校验 Bearer/X-Once-Token/query token 与 Origin（本机 http(s)、file、app://once、null，可显式扩展）。
- `endpoint.ts`：`<dataDir>/run/host.json`（0600）写入 `{url,token,pid,startedAt}`；启动前检测同目录存活宿主（同 pid 不同 token 也拒绝），陈旧 pid 自动接管；关闭只删除 token 匹配的文件。
- `client.ts`：`ProtocolClient.connect` 完成连接与 initialize，支持请求/响应匹配、通知订阅、超时与关闭清理。
- `plugins.changed` 只推送给已 initialize 的连接；每个 socket 独立 `ProtocolConnection`。
- CLI 新增 `once serve [--port]` 与 `once attach <url> [--token]`；attach 不启动内嵌宿主，避免争抢 store 写锁。
- 本地真实子进程冒烟：serve 写 endpoint → attach initialize 并打印 9 个插件/能力 → SIGTERM 后 endpoint 删除。

### M2-05 会话订阅与审批路由（2026-11-29）

- 新增 `SessionHub`：登记协议创建的会话句柄；事件只推给订阅该会话的连接；`session.unsubscribe` 立即停止。
- `session.create/resume/list/subscribe/unsubscribe`、`turn.submit/cancel`、`tools.list`、`command.invoke` 全部接入；`turn.submit` 在 `turn.started` 后返回 `turnId`。
- 订阅快照 `{messages,status,seq,pendingApproval?}`；后订阅/重连客户端可拿到正在等待的审批。
- 审批路由：向订阅该会话且声明 `approval` 的连接广播 `approval.request`；首响获胜，其余收到 `approval.cancelled`；无客户端、全部断开、超时或 turn 取消都按拒绝处理。
- `createProtocolServer` 通过 `harness.setApprovalHandler` 安装 Hub；没有协议客户端时默认拒绝。
- `ProtocolClient` 新增 `onRequest`，可响应服务端 `approval.request`；WS peer 负责服务端请求 id 与回包匹配。
- 协议包预算调整为 1800 行。

### M2-06 配置信任与安装边界（2026-11-29）

- 新增 `PluginInstaller`：只接受 npm 包说明符（可带 `@version`），拒绝本地路径/URL/git/shell 元字符；以参数数组调用 npm，安装到 `<dataDir>/plugins`，维护 `package.json` 与 `package-lock.json`。
- `loadPluginModule` 新增 `installDir`：裸包说明符优先从用户安装目录解析，再回退到发行版依赖。
- Host 新增 `installPlugin` / `removePlugin` / `isBuiltinPlugin`：
  - 安装后立即装载并激活，标记 `installedIds`；
  - 删除先 drain、再 npm uninstall、最后清掉状态记录；
  - 内置/非安装插件删除返回 `HostError('plugin_builtin')`。
- 协议 `plugin.install/remove` 接入；`PluginStatus` 新增 `builtin`。
- `config.set` 支持 `model` 与 `pluginsConfig.<id>`：模型影响后续会话，插件配置返回 `requiresReload`；协议 admin 门禁沿用。
- 项目级 `pluginsConfig` 继续整体忽略（插件尚无配置 schema），保持 clone 仓库不能放宽策略。

### M2-07 Plugin SDK 与一致性测试（2026-11-29）

- `@once/plugin-sdk` 新增 `createTestKernel` / `createEchoProvider`：内存 harness、默认回显 Provider、工具/钩子注入、`loadPlugin` 与事件收集。
- 新增 `runPluginConformanceTests(plugin, { manifest?, config?, setupTimeoutMs?, platform? })`：
  - 插件形态、manifest（apiVersion/main/platforms）、setup、钩子取消、dispose 幂等；
  - 卸载后 `ctx` 拒绝注册/事件、注册表无残留；
  - 工具名冲突检测；
  - 返回 `{ pluginId, passed, cases[] }`，不因单个失败中断其余检查。
- SDK 预算 346/400 行。

### M2-08 MCP Bridge（2026-11-29）

- 新增 `@once/plugin-mcp-bridge`（371/800 行）：stdio 换行分隔 JSON-RPC、请求/响应匹配、超时与 abort。
- setup 内 `initialize` → `notifications/initialized` → `tools/list`，把每个 MCP 工具注册为普通 Tool；schema 直接使用，注解映射 readOnly/destructive/risk。
- `tools/call` 结果映射文本/图片/resource 与 `isError`；工具调用仍经过内核校验、权限、审批、超时、截断与事件审计。
- `ctx.onDispose` 关闭 stdin 并 `killTree`；reload 重新 spawn，旧进程退出。服务端发起的请求回 -32601，避免挂起。
- 配置：`command` 必填，`args`/`env`/`cwd`/`timeoutMs` 可选；setup 总时长受宿主插件级 setupTimeout 约束。

### M2-09 CLI 插件命令（2026-11-29）

- CLI 新增 `once plugin list/add/remove/enable/disable/reload`，支持 `--force`。
- 优先读取 `<dataDir>/run/host.json` 并连接运行中的宿主；连接失败才启动一次性嵌入式宿主。
- `list` 输出 `state<TAB>id<TAB>builtin<TAB>lastError?`；`add` 走 npm 安装并立即激活；`remove` 拒绝内置插件；`enable/disable/reload` 复用宿主语义。
- 嵌入式宿主的 enable/disable 不跨进程持久化；需要在运行中宿主或配置里声明。
- CLI 预算 797/800 行；smoke 新增 `plugin list`。

### M2-10 热插拔验收套件（2026-11-29）

- 新增 `packages/host/test/m2-acceptance.test.ts`，逐条覆盖 architecture §14：
  1. 热禁用 tools-shell：在途 shell wait 完成，下一轮工具列表移除。
  2. 热启用：安装新插件后工具进入下一轮 schema。
  3. 热重载 Provider：新配置生效；活跃 turn 默认 `plugin_busy`，force 中止。
  4. 策略替换：禁用后回落内核 ask；新策略 deny；durable 历史不变。
  5. 压缩插拔：启用产生 compacted；禁用后不再产生；durable 日志不变。
  6. 崩溃隔离：setup 失败标记 failed/lastError，宿主继续。
  7. 无硬依赖：`inspect()` 发现同伴缺失并结构化降级，其它会话正常。
  8. 存储切换：无会话可切换；有会话拒绝；force 后 resume 明确不可用。
  9. 中断恢复：启停插件后 resume 一致；半截 turn 修复为错误结果。
  10. 单写者：第二宿主拒绝，JSONL 每行可解析。
- 新增 `official-plugins.test.ts`：9 个官方插件全部通过 SDK 一致性测试。
- MCP echo 工具经 Host dispatch 验证审批与审计路径。

### M3-01 Electron 薄壳与宿主监管（2026-11-29）

- 新增 workspace 包 `@once/desktop`（918 行源码），依赖 `@once/host`、`@once/protocol` 与官方插件；Electron 45 作为 devDependency。
- 进程形态：main 创建窗口后由 `HostSupervisor` 用 `utilityProcess.fork` 拉起宿主；`utilityProcess` 入口是 CJS 引导 `runtime/host-entry.cjs`，动态 import ESM 的 `dist/host-main.js`，规避 Electron 对 ESM 入口的限制。
- 宿主子进程：`createHost`（默认 mock Provider + demo 工具 + 官方插件、JSONL store、policy ask）→ `createWsServer` → 内部 IPC 上报 `ready { endpoint, plugins, capabilities, protocolVersion }`；支持 `shutdown` 优雅关闭，Node fork 下额外监听 `disconnect`。
- `HostSupervisor`（纯 Node，可测试）：
  - 状态机 `stopped → starting → ready → restarting → … → failed`，显式 `stop` 进入 `stopping → stopped`；
  - 就绪超时、error 消息、非预期退出都触发重启；指数退避 500ms→8s，连续失败超过 5 次进入 failed；
  - 稳定运行 30s 清零失败计数；等待重启期间 stop 会取消计时器；
  - stop 发送 `shutdown`，超时 kill，再超时放弃；只接受本机回环 endpoint。
- 内部 IPC（`HOST_IPC_VERSION=1`）只承载启动/监管信息，不承载业务协议；main 与 utilityProcess、Node fork 共用同一份信封校验。
- 渲染层安全：`nodeIntegration:false`、`contextIsolation:true`、`sandbox:true`、禁用 webview/导航/新窗口；CSP `default-src 'none'` 且 `connect-src` 仅本机 WS；preload 只暴露 `bootstrap()` 与 `onHostState()`；主会话权限请求一律拒绝。
- 渲染状态页：先订阅状态再取快照；收到 endpoint 后用 `?token=` 连 WS 并 `initialize`，展示宿主状态、pid、协议版本与插件数；宿主重启后自动重连。
- 崩溃恢复：宿主崩溃后 endpoint 清空、渲染层断开；新宿主读到同一数据目录，store stale 锁接管；渲染层拿到新 token 重连。
- 冒烟：`npm run smoke:desktop` 启动真实 Electron（隐藏窗口、禁用 GPU），断言渲染层无 `require`/`module`、preload 仅两个键、SIGKILL 宿主后 pid 变化并自动重连，退出后 endpoint 已删除。
- 静态门禁新增 desktop 体量预算与渲染层安全扫描（CSP、无 Node、preload 最小面）。

### M3-02 对话客户端（2026-11-29）

- 渲染层改为 `app://once` 自定义协议加载：main 在 ready 后 `protocol.handle`，只服务 `renderer/` 与 `dist/client/`，路径穿越 403、其余 404；页面拥有稳定 Origin，可以使用 ES 模块，不需要放开通用的 `file://` 访问开关。
- 新增渲染层客户端（`src/client`，1578 行）：
  - `protocol.ts`：浏览器 WebSocket JSON-RPC 客户端，token 走 query；支持请求/响应、通知、服务端请求、超时、关闭与错误映射。
  - `state.ts`：与内核一致的会话折叠——`turn.started` 生成 user 消息、`tool.completed` 生成 tool 消息、流式文本/推理与工具参数累积、按 `seq` 去重。
  - `timeline.ts`：消息摊平为用户气泡、助手气泡与工具卡；工具结果按 `callId` 回填，实时工具卡追加。
  - `format.ts`：时间、标题、JSON、diff 分色等纯展示函数。
  - `app.ts`：会话列表/新建/resume、流式渲染、工具卡、审批弹窗（once/session/拒绝、Esc）、插件状态、断线重连与快照恢复；所有内容走 `textContent`。
- 交互细节：
  - 启动先订阅宿主状态再取 bootstrap，避免错过连接窗口。
  - 宿主重启期间清空 endpoint 并关闭审批；新 endpoint 到达后重新 initialize、恢复当前会话并重新 subscribe。
  - 审批请求与快照 `pendingApproval` 按 `requestId` 去重；审批取消、切换会话、turn 结束、宿主断开都会清理挂起响应。
  - 运行中禁用输入并显示取消按钮；turn 结束后刷新会话列表。
- 安全门禁扩展：`app://once` 页面必须加载 `/client/app.js`；客户端源码禁止 `node:`、`electron`、`process.`、`innerHTML`、`insertAdjacentHTML`、`eval`/`new Function`；桌面预算拆为 main 1300 / 客户端 1700。
- 测试：新增 8 个状态折叠测试与 7 个客户端协议测试；Electron UI 冒烟覆盖新建会话、echo 工具轮次、审批 diff 与允许、SIGKILL 后 8 条消息与会话列表恢复。
- 根 `tsconfig` 增加 DOM lib 以类型检查渲染层；kernel 的静态门禁仍禁止 `node:*`/`process`。

### M3-03 桌面打包（2026-11-29）

- `scripts/stage.mjs`：把 `dist/`、`runtime/`、`renderer/` 与 14 个工作区包（`package.json + dist`）、`ws` 复制到 `.stage/app`；staging 无 symlink，模块解析与开发态一致。`.stage/` 已加入 `.gitignore`。
- `electron-builder.yml`：appId `com.once.harness`、productName `once`、固定 `electronVersion: 45.5.0`、asar + `asarUnpack`（dist/runtime/node_modules）、dmg 与 NSIS、`identity: null` 跳过签名、NSIS `runAfterFinish: false`。
- 打包宿主的路径修复：打包后 `app.getAppPath()` 是 `app.asar` 文件；main 计算 `hostRoot = app.asar.unpacked`，把它用于 utilityProcess 的入口与 cwd。此前 cwd 指向文件导致宿主秒退。
- 图标：`scripts/make-icon.mjs` 无依赖生成 1024px PNG（深色圆角底 + 蓝色环），electron-builder 转换为 icns/ico。
- 冒烟：
  - `smoke-packaged.mjs`：定位 `mac*/once.app` 或 `win-unpacked/once.exe`，校验 `app.asar` 存在，带 `--smoke` 启动并检查退出码与 endpoint 清理。
  - `smoke-installer.mjs`：macOS 用 `hdiutil` 挂载 dmg 后运行；Windows 用 NSIS `/S /D=<无空格路径>` 静默安装、等待 exe 出现后运行，并清理安装目录。
- CI 在双平台 `verify` 之后追加对应平台的 `package:desktop:<mac|win>` 与 `smoke:installer`，设置 `CSC_IDENTITY_AUTO_DISCOVERY=false`。
- 静态门禁新增打包配置检查：appId/productName/asar/unpack/dmg/NSIS、图标与 staging 脚本必须存在。
- 本机验证：`package:desktop:dir` + `smoke:packaged` 通过；`package:desktop:mac` 生成 x64 dmg，`smoke:installer` 挂载后完整 UI 冒烟通过。

### M3-04 签名与公证（2026-11-29）

- `electron-builder.yml`：macOS `hardenedRuntime: true`、`gatekeeperAssess: false`、`notarize: true`，移除固定 `identity: null`；有证书时 electron-builder 自动签名并调用 `@electron/notarize`（notarytool + staple）。Windows 配置 `CSC_LINK`/`CSC_KEY_PASSWORD` 后自动 Authenticode 签名。静态门禁检查这些配置且禁止 `identity: null`。
- `scripts/check-signing-env.mjs`：发布前检查 `CSC_LINK`/`CSC_KEY_PASSWORD` 与 Apple 凭据（Apple ID 三件套或 App Store Connect API Key），只输出缺失变量名。
- `scripts/report-signature.mjs`：
  - macOS：`codesign -dv` Authority、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess`。
  - Windows：PowerShell `Get-AuthenticodeSignature` 检查 `once.exe` 与安装包状态与 Subject。
  - 默认只报告并退出 0；`--require-signed` 时任何一项不合格退出 1。
- `.github/workflows/release-sign.yml`：手动触发，mac/win 各自检查凭据 → `verify` → 签名打包 → `--require-signed` → 上传 artifacts。
- 常规 CI 在安装冒烟后运行 `report:signature`，明确打印 `unsigned（降级构建…）`，不阻塞。
- 本机验证（无证书）：unsigned dmg 构建 + 安装冒烟通过；`report:signature` 输出 unsigned/verify fail/未 staple/Gatekeeper rejected；`check-signing-env` 列出缺失变量并退出 1。
- **阻塞**：真实签名与公证需要 Apple Developer ID、Windows 代码签名证书与对应 GitHub secrets；在配置前 M3-04 保持 🟡。

### M3-05 桌面端到端（2026-11-29）

- 开发态 `smoke:desktop`、打包态 `smoke:packaged`、安装态 `smoke:installer` 共用同一套 `--smoke` 端到端流程；M3-05 只扩展流程本身，不新增测试入口。
- 流程覆盖：
  1. 启动并连接宿主，校验渲染层无 Node、`app://once`、preload 最小面。
  2. 新建会话 A，发送 `hello`，验证 echo 工具卡与最终文本（4 条消息）。
  3. 发送 `write: ...`，审批弹窗渲染 diff，选择「允许一次」，turn 继续完成。
  4. 再次发送写入，选择「拒绝」：工具卡标记 error，模型收到结构化错误后继续，消息继续增长。
  5. 新建会话 B 并完成一轮；点击列表切回 A，验证消息从订阅快照恢复。
  6. SIGKILL 宿主：自动重启、渲染层重连、当前会话 A 的 12 条消息从 store 恢复。
  7. 重启后切到会话 B（resume + subscribe），4 条消息恢复；校验会话列表、插件列表与 DOM。
- 发现并修复真实缺陷：同一宿主内 `session.resume` 会与内核已存在的会话句柄冲突（`会话已存在`）。客户端改为 **先 subscribe，只有未知会话才 resume**。
- 状态页 smoke 接口新增 `sessionIds`、`toolStatuses`、`messageCount`，便于断言拒绝与多会话。
- 本机验证：开发态、DMG 安装态均通过完整流程（12 + 4 条消息、两次会话切换、SIGKILL 重启）。

### M3-06 发布流水线（2026-11-29）

- `scripts/stage.mjs` 支持 `ONCE_DESKTOP_VERSION`：去掉 `v` 前缀、校验 semver、写入 staged package.json；electron-builder 据此命名产物并设置应用版本。
- `.github/workflows/release.yml`（`v*` tag）：
  - macOS / Windows 各自 `npm ci` → `verify` → `check-signing-env --optional` → 打包 → 安装冒烟 →（有 CSC_LINK 时）`report:signature -- --require-signed` → 上传 dmg/setup 与签名摘要。
  - `release` job（ubuntu）下载两端 artifacts，生成 release notes 与 SHA256SUMS，`gh release create --draft`。
  - 签名 secrets 缺失时生成 unsigned 产物，并在 notes 中明确标注；配置后自动启用签名校验。
- `scripts/release-notes.mjs`：版本、安装说明、签名状态与原始报告、相对上一 tag 的变更、产物清单、校验命令、commit。
- `scripts/checksums.mjs`：只纳入 dmg/exe，排序稳定，输出 `SHA256SUMS.txt`。
- 静态门禁新增发布检查：release workflow 必须包含 tag 触发、版本注入、安装冒烟、checksum、draft release；release-sign workflow 与两个脚本必须存在。
- 本机验证：`release-notes`/`checksums` 在临时产物目录运行正常；`ONCE_DESKTOP_VERSION=v0.3.0` staging 版本为 0.3.0；workflow YAML 解析通过。
- 收尾修正：签名报告支持 `--output` 直接写 UTF-8 文件（避免 PowerShell 重定向编码差异）；Windows `NotSigned/Unknown` 等状态也识别为 unsigned；新增 `release-scripts.test.ts` 覆盖 signed/unsigned notes 与 checksum。
- **待验证**：首次真实 tag 运行（计划在 M3 阶段收尾推送 `v0.3.0`）。
- 首次 `v0.3.0` tag 运行发现并修复 UI 竞态：新建会话后 `session.list` 可能早于 JSONL 落盘，导致侧栏缺少当前会话、安装包端到端超时。现在 `mergeSessionSummaries` 会保留当前会话摘要；新增客户端测试并连续 3 次 smoke 通过。
- 第二次 tag 运行发现：release job 将未配置 secret 以空字符串注入，electron-builder 把 `CSC_LINK=""` 当成证书路径（`apps/desktop not a file`），且 tag 触发隐式发布。新增 `scripts/pack.mjs`：过滤空签名变量并显式 `--publish never`；本地以 `ONCE_DESKTOP_VERSION=v0.3.0` + 空签名变量复现并验证通过。
- 第三次 tag 运行：macOS 与 Windows 打包 + 安装冒烟均成功并上传 artifacts；最后的 `draft release` job 因私有仓库 Actions 分钟/花费额度 **未启动**（GitHub 侧 billing 提示，非代码失败）。当时用同一 run 的 artifacts 本地生成 notes/checksum 并创建 draft release，同时在 [release.md](knowledge/release.md#6-故障回退release-job-未启动) 记录回退步骤。
- 第四次 tag 运行（2026-11-29，仓库转公开后）：删除旧 tag 与手工 draft，按当前 `main` 重新打 `v0.3.0` 并推送（[run 46233658580](https://github.com/onceccc/once-harness/actions/runs/46233658580)）。`package (macOS)`、`package (Windows)`、`draft release` 三个 job 全部成功，draft 由流水线自动创建并含 dmg、NSIS setup 与 `SHA256SUMS.txt`；产物扁平化与空签名变量修复在生产路径上得到验证，回退路径不再需要。已知遗留：`actions/download-artifact@v4` 的 Node 20 弃用提示（非阻塞）。

### M3-07 用户文档与工作目录修复（2026-11-29）

- 新增 `docs/user-guide.md`：
  - 安装与校验（dmg/NSIS、Gatekeeper/SmartScreen、SHA256）、卸载；
  - 首次使用、默认 mock 模型、审批语义；
  - 真实模型配置：Anthropic、OpenAI、DeepSeek/兼容网关，`${env:VAR}` 与 GUI 启动不继承 shell 环境变量的注意事项；
  - 工作目录、`limits`、`pluginsConfig`；
  - 默认插件清单、通过用户配置选择插件、CLI 安装/启停/重载与 npm 依赖；
  - 数据目录、隐私、清理；常见故障与日志；已知限制。
- README 文档表与 `operations.md` 增加用户指南入口。
- 修复用户级 `cwd` 被忽略的问题：`loadHostConfig` 现按 `overrides.cwd > 用户 cwd > options.cwd > process.cwd` 解析；项目级 `cwd` 仍忽略并告警。这样桌面用户可以在 `~/.once/config.json` 指定工作目录（当前 UI 无选择器）。
- 新增 `config.test.ts` 覆盖用户 cwd、显式覆盖优先与项目 cwd 忽略；host 测试 61 个，总计 255。

### M4-01 系统钥匙串（2026-11-29）

- 契约先行：architecture §5.6 增加 `${keychain:NAME}` 语义（宿主解析、缺失回退同名 env 并每名字告警一次、两者都没有时报错且只出现名字）；§6.1 增加 `config.get` 凭据脱敏；§8 凭据行改为平台 keychain 抽象；§13 增加 D-14（钥匙串是宿主插值开关，不是内核插件）。
- `packages/platform/src/keychain.ts`：
  - `keychainGet/Set/Delete(name)`，服务名固定 `once-harness`，条目名限制 `[A-Za-z0-9._-]{1,128}`；
  - macOS：读取用 `security find-generic-password -s -a -w`（44 = 不存在）；写入用 `security -i` 从 **stdin** 执行 `add-generic-password`，密钥不进 argv，写入后回读校验（`security -i` 命令失败也常返回 0）；删除用 `delete-generic-password`；
  - Windows：`powershell.exe -NoProfile -NonInteractive -Command -`，WinRT `PasswordVault`；写入时密钥以 base64 嵌入 stdin 脚本，再 `PasswordCredential` 写入并回读校验；删除/读取用退出码 3 表示不存在；
  - 值限制可打印 ASCII（`security` 对非 ASCII 会以十六进制回显，无法与普通值区分）；`CommandRunner` 可注入，单测不碰真实钥匙串。
- `packages/host/src/config.ts`：`interpolate` 改为异步；`${env:NAME}` 行为不变；`${keychain:NAME}` 单次加载内按名字缓存，命中直接用，缺失/不可用回退 env 并以 `warnings` 告警；`LoadHostConfigOptions.keychain` 供测试注入。
- `apps/cli`：新增 `once keychain set|get|delete`；TTY 下隐藏输入，管道下读整个 stdin；`get` 未找到退出码 1；CLI 预算 800 → 900。
- `packages/protocol/src/methods.ts`：`config.get` 递归把 `apiKey`/`token`/`secret`/`password`/`credential`/`authorization` 字段替换为 `[redacted]`，修复此前 `${env:...}` 解析后的密钥可被 admin 客户端读出的问题。
- 预算调整（architecture §2.4 同步）：platform 500 → 650（当前 554）、host 2000 → 2100（当前 2034）、cli 800 → 900（当前 868）。
- 取舍：按 roadmap「独立插件或独立开关」选择开关形态，不新增内核 `PluginContext` 密钥服务；这样插值对所有插件配置（含第三方 Provider、MCP `env`）通用，M2 冻结的插件 API 与内核保持不变。

### M4-06 性能与边界加固（2026-11-29）

- 遍历上限：`walkFiles` 增加 `maxScanned` / `WalkStats`，按「文件 + 目录」计数；glob 与 grep 使用 `maxScannedFiles`，达到上限提前结束并标注 `[... 扫描已达上限 N 个条目]`（此前 glob 只限制结果数，目录特别多时会无限扫描）。
- 长路径：`fs-utils.fsPath()` 统一走 `toLongPath()`，覆盖 `realpath` / `stat` / `readdir` / `readFile` / `writeFile` / `mkdir`；显示与错误信息仍用用户输入路径。
- 编码边界：`readTextFile` 识别 UTF-16 LE/BE BOM 并明确报错，不再落入「二进制」；shell 输出改用 `StringDecoder`，避免多字节字符跨 chunk 变成 U+FFFD。
- 输出/上下文上限：shell 的 `maxOutputChars` 改为 stdout 与 stderr 合计（此前各自计算，实际可达 2×）；grep 正则限制 500 字符、单条匹配行展示限制 400 字符；glob/grep 的 `data` 增加 `scanned` 计数。
- 共享 `displayPath` 收敛到 `fs-utils`，tools-fs 预算 771/800，tools-shell 291/800。

### M4-05 审计导出与可选遥测（2026-11-29）

- 新增 `@once/plugin-audit-export`（177/800 行）：只订阅事件，不注册工具/Provider/钩子，不改变内核行为。
- 配置：`enabled`（默认 false）、`mode: redacted | metadata`、`dir`（默认 `audit`，相对插件 dataDir）、`includeTransient`（默认 false）、`redactPatterns`（默认 true）。
- 输出：`events-YYYY-MM-DD.jsonl`（UTC 分日，目录 0700、文件 0600），每行一个事件；redacted 写完整事件，metadata 只写类型/计数/决策。
- 脱敏：字段名（token/secret/password/credential/authorization/apiKey/accessKey/privateKey，归一化后完整匹配，`maxInputTokens` 不受影响）+ 字符串形态（私钥块、Bearer、`sk-/pk-/rk-`、GitHub token、AKIA）。
- 生命周期：`subscribe` 只入队；串行 append；`onDispose` 等待队列；写失败只告警一次，不向内核抛错。
- 「可选遥测」以 metadata 模式落地：只含类型与计数，无内容、无网络；外部系统消费 JSONL。
- 官方插件一致性测试覆盖本插件（`official-plugins.test.ts`），知识库新增 `modules/audit-export.md`。
- 首次 CI 暴露两处问题并修复：根 `tsconfig.json` 缺少新包 paths（干净 checkout 的 typecheck 找不到模块）；私钥块正则被 CodeQL 判为多项式回溯，改为逐行状态机。

### M4-04 模型摘要压缩（2026-11-29）

- 契约：`PluginContext` 新增只读 `resolveProvider(model)`（architecture §5.3 / §13 D-15）；M2 冻结的插件 API 按「只增不改」扩展。插件拿不到注册表对象，不能借此提交 turn。
- `context-budget` 新增可替换 `Summarizer` 与 `createModelSummarizer(resolve, { maxInputChars, timeoutMs })`：
  - 用当前 turn 的 Provider 与模型（`context.build` 的 `model`），把被裁剪消息摊平、按 `modelMaxInputChars` 截断；
  - 收集流式文本并按 `summaryMaxChars` 截断；超时、abort、空输出、Provider 异常均返回 undefined；
  - 摘要请求 system id 为 `context.budget.summarizer`，不写入会话事件，也不影响主循环 usage。
- 配置：`summarizer: extractive | model`（默认 extractive）、`modelMaxInputChars`（8000）、`modelTimeoutMs`（15000）、`maxModelCallsPerSession`（10，0 = 只用提取式）。
- 回退与缓存：模型失败或超出调用预算时回退提取式；缓存键包含引擎，同 `seq`/裁剪点复用已有摘要（已有 model 缓存不消耗预算）。
- 事件 `compacted` 增加 `engine` 字段（transient）。
- 测试：context-budget 4 → 9（+5），kernel +1，总计 285。

### M4-03 插件进程隔离（2026-11-29）

- 新增 `@once/plugin-sidecar`（1065/1200 行，XL 例外已在 architecture §2.4 列明）：父进程只注册普通代理，内核契约不变（D-16）。
- 协议：stdin/stdout NDJSON，首条 `init`；子进程 `ready` 带 manifest（工具/Provider/命令/钩子/是否订阅）；`request/response`、`provider.start/event/end/error`、`provider.cancel`、`event`、`emit`、`shutdown`。
- 能力 API：子进程只拿到 `PluginContext` 子集；`capabilities` 控制 tools/providers/commands/hooks/events；`registerStore` 始终拒绝，`resolveProvider` 不可用。
- 隔离与边界：子进程环境变量按白名单过滤（PATH/HOME/SystemRoot/TEMP 等）+ 显式 `env`；崩溃/非法 JSON/超长消息只让挂起请求与 Provider 流失败，`tool.call` 返回 `[sidecar_unavailable]`；不自动重启。
- 生命周期：启动超时 kill；`onDispose` 发送 `shutdown`，超时 `killTree`；卸载/暂停语义沿用内核。
- 预算：插件默认 800 上限不适用于 XL 可选插件，`check-kernel` 增加按名字的 `sidecar: 1200` 例外。
- 测试：新增 7 个真实子进程测试（含能力拒绝与崩溃隔离），总计 292。

### 桌面分栏拖动（2026-11-29）

- 侧栏与主区之间、会话面板与插件面板之间新增 `role="separator"` 分割线：指针拖动、方向键调整（Shift 三倍步长）、双击恢复默认。
- 尺寸约束：侧栏 ≥ 220px（activity bar 改版后为 240px）且主区 ≥ 420px；窗口缩放时重新夹取。
- 尺寸写入 localStorage（`once.layout.sidebar-width` / `once.layout.sessions-height`），重载/重启后恢复。
- 新增 `client/layout.ts` 与 3 个单元测试；渲染层预算 1700 → 1900（当前 1796），`docs/knowledge/testing.md` 已同步。
- 验证：`npm run check`、`npm test`（295/295）、`npm run smoke:desktop` 通过；隐藏窗口实测拖动 ±40/±30、键盘 +16/+48、双击复位与重载恢复。

### 插件功能说明（2026-11-29）

- 侧栏插件列表改为两行：名称 + 功能说明；`内置` 标签仍在首行右侧，列表过长时滚动。
- 说明目录放在 `client/format.ts`（`pluginDescription`），覆盖 15 个内置/演示插件；未收录的第三方插件只显示名称。
- 新增 1 个目录覆盖测试；渲染层 1830/1900 行。
- 验证：`npm test`、`npm run smoke:desktop` 通过；隐藏窗口截图确认两行布局与滚动。

### 插件 README 验收（2026-11-29）

- `scripts/check-knowledge.mjs` 增加插件 README 门禁：每个 `plugins/*` 必须有 `README.md`（≥200 字符），且包含 `## 用途`、`## 配置`、`## 注册能力`、`## 权限与风险`。
- 11 个官方插件补齐 README：用途、配置字段与默认值、注册能力、权限与风险边界。
- 门禁只作用于仓库内官方插件；第三方插件在作者手册中建议提供，宿主装载不强制（README 不是运行时契约）。
- 验证：`npm run check` 输出 `plugins: 11 个插件 README 通过`；`docs/knowledge/plugin-development.md` 增加模板，`testing.md` 同步门禁清单。

### 插件 tab 与 README 展示（2026-11-29）

- 侧栏改为竖向 activity bar（会话 / 插件图标 + 数量角标），插件列表不再常驻；移除会话/插件之间的拖拽分割线，保留侧栏宽度拖动。
- 点击插件后主区域切换为 README 视图，支持「返回对话」与 Esc；新增 `client/markdown.ts` 轻量渲染（标题、列表、表格、代码块、行内代码/粗体，全部 `textContent`）。
- 新增 `scripts/build-plugin-docs.mjs`：构建时汇总 11 个插件 README 为 `apps/desktop/plugin-docs/plugin-docs.json`；staging 复制进应用，`app://once` 新增 `/plugin-docs.json` 路由，CSP `connect-src` 增加 `'self'`。
- 渲染层预算 1900 → 2200（当前 2057）；desktop-main 1234/1300。
- 验证：`npm test`（295/295）、`npm run smoke:desktop`（插件 tab → README → 返回）、`npm run smoke:packaged`（asar 内 plugin-docs 可读）、`npm run check`；隐藏窗口截图确认两行列表与 README 渲染。

### 模型切换与 API Key 引导（2026-11-29）

- 输入框左侧新增模型下拉框：连接后调用 `models.list`，按 Provider 分组；无会话时选择决定下一次 `session.create` 的模型，有会话且空闲时调用 `session.setModel`。
- 契约：`Provider` 增加可选 `isConfigured?()`；`models.list` 返回 `{ providers: [{ provider, configured, models }], defaultModel }`，不需要 admin；新增 durable 事件 `session.model.changed` 与 `Harness.setSessionModel`；协议新增 `session.setModel`，`session.create` 支持 `model`。存储 `list()` 以最后一次模型切换为准。
- 没有已配置 Provider（或宿主因缺少钥匙串/环境变量失败）时自动弹出配置引导：Anthropic / OpenAI / OpenAI 兼容网关；保存后 main 写系统钥匙串、只把 `${keychain:NAME}` 合并进 `~/.once/config.json`（0600，临时文件 + rename），再重启宿主。
- 渲染层不接触 Node/文件系统：preload 只新增受校验的 `configureProvider`；main 校验发送者、Provider 白名单、ASCII 字符集与 Base URL，密钥不进入配置、localStorage 或日志。
- 预算调整（architecture §2.4 同步）：kernel 2500 → 2600（当前 2539）、desktop-client 2200 → 2500（当前 2438）、desktop-main 1300 → 1500（当前 1489）。
- Base URL 校验：自定义 OpenAI 兼容网关填 `https://api.deepseek.com/anthropic` 时直接拒绝，并提示 Anthropic 兼容与 OpenAI 兼容端点的区别；`provider-openai.md` / `user-guide.md` 同步。
- 引导切换 Provider 时模型跟随：换 Provider 或模型不再属于新配置时切到目标模型；同一 Provider 下保留用户已选模型（Anthropic 任意模型、OpenAI `gpt-4.1`/`gpt-4o`、兼容网关同一模型）。OpenAI 选项标注为「OpenAI / ChatGPT（API Key）」。
- 模型下拉框只列已配置 Provider；未配置组隐藏，当前会话/默认模型若来自未配置 Provider 仅保留一个回退项。
- 验证：`npm test`（303/303）、`npm run check`、`npm run smoke:desktop`（模型下拉框非空断言；smoke 使用独立 userData 与 `configFiles:false`，不读取开发机真实配置）通过。

### UI host 与内置 workbench（2026-11-29，已被 2026-11-30 插件包化取代）

- 桌面渲染层拆成 **UI shell**（`client/app.ts`）与 **内置 workbench**（`client/ui/default.ts`）：shell 只做协议连接、会话折叠、审批路由与动作；workbench 拥有窗口内全部布局、DOM 与事件。
- 新增 `client/ui/api.ts` 契约（`UiHost` / `UiState` / `UiActions` / `UiWorkbench` / `RendererRegistry`）与 `client/ui/registry.ts` 内置白名单；`UiState.session` 同时提供保序 `messages` 与派生 `timeline`。
- `renderer/index.html` 变为空启动器（`#root` + CSP + `/client/app.js`）；默认 workbench 通过 `fetch('/workbench/default.html')` + `DOMParser` 装载模板，不使用 `innerHTML`。
- Phase 1 只加载 `BUILTIN_WORKBENCHES` 白名单（`once.workbench.default`）；不扫描 `<dataDir>/plugins`，不加载第三方 UI 代码。workbench 加载失败时 shell 仍连接宿主，审批直接返回拒绝，避免悬挂。
- 预算调整（architecture §2.4 同步）：desktop-client 2500 → 3000（当前 2821）。
- 验证：`npm test`（307/307）、`npm run build -w @once/desktop`、`npm run smoke:desktop`（完整对话/审批/重启恢复）、`npm run package:desktop:dir` + `npm run smoke:packaged`（asar 内模板可加载）、`node scripts/check-kernel.mjs`、`npm run typecheck`。

### 内置 UI 插件包化（2026-11-30）

- UI 契约抽到 `@once/ui-sdk`（类型-only：`UiState` / `UiActions` / `UiHost` / `UiWorkbench` / `UiRendererRegistry` 接口）；默认 workbench 移到 `plugins/ui-default`，模板与样式在 `assets/`，构建复制到 `dist/`。
- 桌面只保留 shell、内置白名单（`@once/plugin-ui-default`）与 `app://once/ui-plugins/<id>/...` 资产路由；`client/ui/registry.ts` 动态 import 插件入口，`launcher/builtin-ui-plugins.ts` 用 ESM `import.meta.resolve` 解析包目录。
- 插件浏览器入口只含相对 import：`EntryRendererRegistry` 实现随插件打包，避免浏览器解析裸包名 `@once/ui-sdk`。
- 预算（architecture §2.4 同步）：`packages/ui-sdk` 243/500、`plugins/ui-default` 1140/1400、desktop-client 1583/3000、desktop-main 1395/1500。
- 验证：`npm test`（310/310，desktop 39 + ui-default 7）、`npm run check`、`npm run smoke:desktop`、`npm run package:desktop:dir` + `npm run smoke:packaged`（asar 内插件资产可加载）。

### 测试覆盖

共 310 个：kernel 58、host 62、protocol 22、plugin-sdk 7、cli 11、platform 21、store 10、tools-fs 10、tools-shell 9、policy 8、prompt 3、anthropic 8、openai 8、context-budget 9、mcp-bridge 5、audit-export 6、sidecar 7、desktop 39、ui-default 7。覆盖闭环、工具异常/超时/截断、白名单、审批与拒绝、重放、半截 turn、插件生命周期与热插拔、协议与 WS、安装边界、MCP、桌面监管与崩溃恢复、渲染层安全与事件折叠/seq 去重、侧栏 tab 与 README 渲染、分栏尺寸约束、插件描述目录、模型目录与切换、Provider 引导写钥匙串/占位符、钥匙串读写与配置插值、`config.get` 脱敏、工具边界（遍历/编码/长路径/输出上限）、审计导出脱敏与默认关闭、模型摘要与回退、sidecar 代理与能力隔离、UI 渲染器优先级/回退与插件入口。

---

## 4. 与 architecture.md 的补充与取舍

已同步到 architecture.md 的**增量契约**：

1. JSON Schema 子集增加 `additionalProperties` 与联合 `type`（§4.3）。
2. 新增 transient 事件 `tool_call.start`（§4.7）。
3. `PluginContext.emit` 增加可选 `sessionId`；缺省为宿主级事件，不写入会话日志（§5.3）。
4. `PluginContext.resolveProvider(model)` 只读解析 Provider，供模型摘要等插件能力使用（§5.3、§13 D-15）。
5. 新增 durable 事件 `session.model.changed` 与 `Harness.setSessionModel`；`session.create` 接受 `model`（§4.6、§6.1）。
6. `Provider.isConfigured?()` 与只读协议方法 `models.list`；桌面 preload 新增受校验的 `configureProvider`（§5.3、§6.1、§6.3）。

实现层面的取舍（不改变契约）：

- **先规划、后执行**：同一 assistant 消息里的所有工具调用先按顺序完成校验、权限与审批，再按只读/写入规则执行。这样保证审批顺序与事件顺序确定，代价是审批可能集中出现。
- **默认 ask**：没有策略插件时内核聚合结果是 `ask`；审批不可用/超时/断开都按拒绝处理。
- **错误结构**：工具结果用 `[code] message` 前缀表达结构化错误，模型可读，测试可断言。
- **重放边界**：未知事件只在 `StoredEvent` 边界出现，实时事件总线只产生已知事件。
- **会话状态**：`aborted` / `error` 后会话标记 `interrupted`，仍可直接提交下一个 turn。
- **插件生命周期**：M0 的宿主只做启动装载与关闭卸载；运行中 enable/disable/reload/drain 属于 M2，内核已有 `suspendPlugin` 与原子撤销作为基础。

**M4-01 的形态取舍**：roadmap 写的是「钥匙串插件」，实际以宿主插值开关 `${keychain:NAME}` + CLI 管理实现（architecture D-14）。密钥解析本来就在宿主（§5.6）；若做成内核插件密钥服务，每个 Provider（尤其第三方）都要改代码才能受益；开关形态对所有插件配置（含 MCP `env`）通用，且不动 M2 冻结的插件 API 与内核。

**已确认的取舍（2026-11-29）**：不采购代码签名证书（architecture D-17）。v1 以 unsigned 降级构建发布并明确标注；M3-04 的真实签名/公证证据与 M4-02 自动更新一并暂缓，不作为阻塞项。流水线、验证脚本与降级路径保留，证书到位即可恢复。

**已解决的契约缺口**：

- M1-07 前 `ContextDraft` 缺少 `cwd`；2026-11-29 已先修改 architecture.md 增加可选 `cwd`，内核与 prompt-default 同步实现。

---

## 5. 已知限制

- M1 真实模型门已用 DeepSeek（OpenAI 兼容）关闭；Anthropic 真实 API 未实跑，但协议由录制夹具覆盖；CLI 与桌面默认 model 仍是 mock。
- 进程崩溃恢复既有截断 JSONL 模拟，也有 M3-01 的宿主 SIGKILL 集成测试；断电零丢失、工具副作用恰好一次仍不承诺（architecture §7.3）。
- M2 插件 API 与协议已冻结，后续只增不改。
- stdio 宿主传输（非 CLI/Electron 场景）尚未实现；CLI `attach` 仍只观察插件状态，交互式远程会话与审批 UI 由桌面客户端提供。
- MCP 不是安全沙箱；不可信 Server 仍需审批与隔离评估。
- CLI 一次性嵌入式宿主中的 enable/disable 不跨进程保留；运行中宿主或配置文件才是持久状态。
- 项目级 `pluginsConfig` 仍整体忽略（插件尚未声明配置 schema）；运行期 `config.set` 只对 admin 客户端开放。
- 桌面消息按纯文本展示，不做 Markdown 渲染；长输出在 UI 中截断，完整内容仍可从事件恢复。
- 桌面没有工作目录选择器与完整设置页、插件启停按钮（插件面板只读）；API Key 可通过应用内引导配置，工作目录仍需编辑 `~/.once/config.json`。
- 签名/公证流水线与验证已实现，但**已决定不采购证书（D-17）**；当前产物为 unsigned 降级构建，macOS Gatekeeper 与 Windows SmartScreen 会提示，需用户手动放行。
- 无自动更新（M4-02，按 D-17 暂缓）；卸载不清理 `~/.once` 数据。
- grep 仍是同步 JS 正则，没有执行超时；已限制正则长度与单行长度，但复杂回溯仍可能拖慢单个 turn。
- 写文件仍非原子替换；大文件/权限位优化留待后续。
- 审计导出不做轮转/压缩/加密/上传；按日分文件，长期开启需自行清理；形态脱敏是启发式，可能误伤代码片段。
- 模型摘要会增加一次额外模型请求（延迟与费用），但不进内核 usage 记账；预算只按调用次数与输入字符粗控，摘要缓存只在进程内按会话保存。
- sidecar 不是安全沙箱：子进程仍有完整文件/网络权限；工具调用不能中途取消（父进程超时后结果被丢弃），不自动重启，子进程状态不保留。
- 钥匙串条目只支持可打印 ASCII（API key / token 足够）；Windows `PasswordVault` 在无用户会话的服务账户下可能不可用，此时 `${keychain:...}` 回退环境变量并告警；macOS 经 `/usr/bin/security` 读写，密钥短暂存在于宿主内存。
- 桌面默认 mock Provider；应用内引导只覆盖 Anthropic、OpenAI 与单一 OpenAI 兼容网关，复杂 `models` / `headers` / 多网关配置仍需编辑 `~/.once/config.json`。
- 桌面宿主与 CLI 共用数据目录时遵守单写者：第二个宿主的启动会失败并进入重启/失败状态，`lastError` 显示占用方。
- Electron 下插件原生模块 ABI 未验证；默认插件均为纯 JS，原生依赖应走按 ABI 构建或 sidecar。

---

## 6. 下一步（按依赖顺序）

1. **发布 `v0.3.0` draft release**：检查 notes 与 checksum 后人工点击发布。
2. **签名与自动更新（暂缓）**：按 architecture D-17，不采购证书；M3-04 真实签名/公证与 M4-02 自动更新在采购证书或改用企业分发前不启动。恢复步骤见 [signing.md](knowledge/signing.md) 与 roadmap。
3. **维护**：安全更新、依赖升级与社区反馈；新功能以独立提案进入，不改变已冻结的插件 API 与协议。

---

## 7. 知识库同步记录

| 日期 | 变更 | 同步的知识库文件 |
| --- | --- | --- |
| 2026-11-28 | M0 完成；新增 5 个包、内核/宿主/CLI、测试与门禁 | `knowledge/README.md`、`overview.md`、`modules/*.md`、`plugin-development.md`、`plugin-api-reference.md`、`testing.md`、`operations.md` |
| 2026-11-29 | M0 双平台 CI 通过，阶段门关闭 | `progress.md`、根 `README.md`（知识库契约无变化） |
| 2026-11-29 | GitHub Actions 升级至 v7 | `progress.md`、`knowledge/testing.md`（无契约变化） |
| 2026-11-29 | M1-01 platform 实现与测试 | `knowledge/modules/platform.md`、`overview.md`、`testing.md`、`README.md`、`progress.md` |
| 2026-11-29 | M1-01 双平台 CI 通过 | `progress.md`（知识库契约无变化） |
| 2026-11-29 | M1-09 JSONL 存储实现与测试 | `knowledge/modules/store-jsonl.md`、`README.md`、`overview.md`、`testing.md`、`progress.md` |
| 2026-11-29 | M1-10 Host 配置与装载实现 | `knowledge/modules/host.md`、`store-jsonl.md`、`plugin-development.md`、`plugin-api-reference.md`、`kernel.md`、`overview.md`、`testing.md`、`progress.md` |
| 2026-11-29 | M1-04 文件工具实现 | `knowledge/modules/tools-fs.md`、`platform.md`、`README.md`、`overview.md`、`testing.md`、`progress.md` |
| 2026-11-29 | M1-05/M1-06 Shell 与默认策略 | `knowledge/modules/tools-shell.md`、`policy-default.md`、`README.md`、`overview.md`、`testing.md`、`progress.md` |
| 2026-11-29 | M1-07 提示词与 M1-11 CLI | `knowledge/modules/prompt-default.md`、`cli.md`、`host.md`、`kernel.md`、`plugin-api-reference.md`、`overview.md`、`testing.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M1-02/03 Provider、M1-08 预算、M1-12 端到端 | `knowledge/modules/provider-anthropic.md`、`provider-openai.md`、`context-budget.md`、`overview.md`、`testing.md`、`cli.md`、`progress.md` |
| 2026-11-29 | M1 最终 CI 通过；新增真实模型验收脚本 | `progress.md`、`README.md`、`knowledge/operations.md`、`testing.md`（无契约变化） |
| 2026-11-29 | real smoke 支持 DeepSeek | `knowledge/provider-openai.md`、`operations.md`、`progress.md` |
| 2026-11-29 | 真实 DeepSeek 验收通过，M1 阶段门关闭 | `progress.md`、`README.md`（知识库契约无变化） |
| 2026-11-29 | M2-01 插件生命周期与 drain | `knowledge/modules/kernel.md`、`host.md`、`plugin-development.md`、`plugin-api-reference.md`、`overview.md`、`testing.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M2-02 热启停与 reload | `knowledge/modules/kernel.md`、`host.md`、`plugin-development.md`、`plugin-api-reference.md`、`overview.md`、`testing.md`、`progress.md` |
| 2026-11-29 | M2-03 协议包与插件管理 | 新增 `knowledge/modules/protocol.md`；`README.md`、`overview.md`、`host.md`、`testing.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M2-01..M2-03 双平台 CI 通过 | `progress.md`、`README.md`（契约无变化） |
| 2026-11-29 | M2-04 WS 守护进程与 attach | `knowledge/modules/protocol.md`、`cli.md`、`operations.md`、`overview.md`、`testing.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M2-04 双平台 CI 通过 | `progress.md`、`README.md`（契约无变化） |
| 2026-11-29 | M2-05 会话订阅与审批路由 | `knowledge/modules/protocol.md`、`cli.md`、`operations.md`、`overview.md`、`testing.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M2-05 双平台 CI 通过 | `progress.md`、`README.md`（契约无变化） |
| 2026-11-29 | M2-06 配置信任与安装边界 | `knowledge/modules/host.md`、`protocol.md`、`overview.md`、`testing.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M2-06 双平台 CI 通过 | `progress.md`、`README.md`（契约无变化） |
| 2026-11-29 | M2-07 Plugin SDK 与一致性测试 | `knowledge/plugin-development.md`、`plugin-api-reference.md`、`overview.md`、`testing.md`、`progress.md` |
| 2026-11-29 | M2-07 双平台 CI 通过 | `progress.md`、`README.md`（契约无变化） |
| 2026-11-29 | M2-08 MCP Bridge | 新增 `knowledge/modules/mcp-bridge.md`；`README.md`、`overview.md`、`testing.md`、`progress.md` |
| 2026-11-29 | M2-08 双平台 CI 通过 | `progress.md`、`README.md`（契约无变化） |
| 2026-11-29 | M2-09 CLI 插件命令 | `knowledge/modules/cli.md`、`operations.md`、`overview.md`、`testing.md`、`progress.md` |
| 2026-11-29 | M2-09 双平台 CI 通过 | `progress.md`、`README.md`（契约无变化） |
| 2026-11-29 | M2-10 验收套件与官方插件一致性 | `knowledge/testing.md`、`overview.md`、`mcp-bridge.md`、`progress.md` |
| 2026-11-29 | M2 阶段门关闭（M2-01..M2-10 CI） | `progress.md`、`README.md`（契约无变化） |
| 2026-11-29 | M3-01 Electron 薄壳与宿主监管 | 新增 `knowledge/modules/desktop.md`、`knowledge/security.md`；`README.md`、`overview.md`、`testing.md`、`operations.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M3-01 双平台 CI 通过 | `progress.md`（契约无变化） |
| 2026-11-29 | M3-02 对话客户端 | `knowledge/modules/desktop.md`、`overview.md`、`testing.md`、`operations.md`、`security.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M3-02 双平台 CI 通过 | `progress.md`（契约无变化） |
| 2026-11-29 | M3-03 桌面打包 | `knowledge/modules/desktop.md`、`overview.md`、`testing.md`、`operations.md`、`security.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M3-03 双平台 CI 通过 | `progress.md`（契约无变化） |
| 2026-11-29 | M3-04 签名/公证流水线 | 新增 `knowledge/signing.md`；`README.md`、`modules/desktop.md`、`testing.md`、`operations.md`、`security.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M3-05 桌面端到端 | `knowledge/modules/desktop.md`、`testing.md`、`operations.md`、`progress.md` |
| 2026-11-29 | M3-05 双平台 CI 通过 | `progress.md`（契约无变化） |
| 2026-11-29 | M3-06 发布流水线 | 新增 `knowledge/release.md`；`README.md`、`modules/desktop.md`、`testing.md`、`operations.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M3-07 用户文档与用户级 cwd | 新增 `docs/user-guide.md`；`README.md`、`modules/host.md`、`architecture.md`、`progress.md` |
| 2026-11-29 | M3-07 双平台 CI 通过 | `progress.md`（契约无变化） |
| 2026-11-29 | M3 阶段 tag `v0.3.0` 与 draft release | `progress.md`、`release.md`、`release.yml`、`collect-artifacts.mjs`（发布产物与回退） |
| 2026-11-29 | M3-06 复跑通过，release 流水线自动产出 draft | `progress.md`、`release.md`、`README.md`（契约无变化） |
| 2026-11-29 | M4-01 系统钥匙串 | `architecture.md`（§2.4 / §5.6 / §6.1 / §8 / §13 D-14）、`knowledge/modules/platform.md`、`host.md`、`cli.md`、`protocol.md`、`security.md`、`testing.md`、`operations.md`、`overview.md`、`user-guide.md`、`progress.md` |
| 2026-11-29 | M4-06 性能与边界加固 | `knowledge/modules/tools-fs.md`、`tools-shell.md`、`testing.md`、`progress.md` |
| 2026-11-29 | M4-05 审计导出 | 新增 `knowledge/modules/audit-export.md`；`README.md`、`overview.md`、`testing.md`、`operations.md`、`user-guide.md`、`security.md`（引用）、`progress.md` |
| 2026-11-29 | M4-04 模型摘要压缩 | `architecture.md`（§5.3 / §13 D-15）、`knowledge/modules/context-budget.md`、`kernel.md`、`plugin-api-reference.md`、`overview.md`、`testing.md`、`user-guide.md`、`progress.md` |
| 2026-11-29 | M4-03 插件进程隔离 | `architecture.md`（§2.4 / §5.5 / D-16）、新增 `knowledge/modules/sidecar.md`；`README.md`、`overview.md`、`testing.md`、`security.md`、`operations.md`、`user-guide.md`、`progress.md` |
| 2026-11-29 | 模型切换与 API Key 引导 | `architecture.md`（§2.4 / §4.6 / §5.3 / §6.1 / §6.3）、`knowledge/modules/kernel.md`、`protocol.md`、`desktop.md`、`provider-anthropic.md`、`provider-openai.md`、`store-jsonl.md`、`plugin-api-reference.md`、`testing.md`、`user-guide.md`、`progress.md` |
| 2026-11-29 | 决定不采购证书，M3-04 / M4-02 暂缓 | `architecture.md`（D-17）、`knowledge/signing.md`、`knowledge/release.md`、`user-guide.md`、`progress.md` |
| 2026-11-29 | M5-01/M5-02 UI host 与内置 workbench | `architecture.md`（§1.2 / §2.4 / §4.8 / §5.1 / §5.9 / §6.3 / §13 D-18 / §14）、新增 `knowledge/ui-host.md`；`knowledge/README.md`、`modules/desktop.md`、`security.md`、`roadmap.md`、`progress.md` |
| 2026-11-30 | 内置 UI 插件包化：`@once/ui-sdk` + `plugins/ui-default` | `architecture.md`（§2.4 / §5.9 / §6.3 / D-18）、`knowledge/ui-host.md`、新增 `knowledge/modules/ui-sdk.md`、`knowledge/modules/ui-default.md`、`knowledge/README.md`、`modules/desktop.md`、`security.md`、`roadmap.md`、`progress.md` |

同步规则与影响矩阵见 [knowledge/README.md](knowledge/README.md)。`npm run check` 会验证每个 workspace 包至少被知识库覆盖。

---

## 8. 变更日志

- **2026-11-28**：按 architecture v1.1 重置实现；完成 M0 全部任务与本地验证；建立进度文件与知识库；architecture.md 记录 3 处增量契约。
- **2026-11-29**：首次双平台 CI 通过（`run 46169242363`），M0 阶段门关闭。
- **2026-11-29**：`actions/checkout` 与 `actions/setup-node` 升级到 v7，双平台 CI 再次通过（`run 46169591939`）。
- **2026-11-29**：完成 M1-01 platform（shell / killTree / 路径 / EOL / UTF-8），新增 16 个测试；静态门禁覆盖全部包体量预算。
- **2026-11-29**：M1-01 双平台 CI 通过（[run 46170152051](https://github.com/onceccc/once-harness/actions/runs/46170152051)）。
- **2026-11-29**：完成 M1-09 JSONL 存储插件（锁 / 崩溃容错 / 恢复），新增 9 个测试。
- **2026-11-29**：完成 M1-10 Host 配置分层、manifest 装载、store 落盘与 resume，新增 18 个测试。
- **2026-11-29**：完成 M1-04 文件工具（read/write/edit/glob/grep），新增 7 个测试；`decodeUtf8` 保留 BOM。
- **2026-11-29**：完成 M1-05 Shell 工具与 M1-06 默认策略，新增 13 个测试；会话级授权改为按 sessionId 隔离。
- **2026-11-29**：完成 M1-07 提示词（`ContextDraft.cwd`）与 M1-11 CLI（默认发行版、配置、session list/resume），新增 8 个测试与 4 条 CLI 冒烟。
- **2026-11-29**：完成 M1-02/03 Provider、M1-08 上下文预算、M1-12 端到端，新增 23 个测试；M1 功能收尾。
- **2026-11-29**：M1 最终双平台 CI 通过（[run 46174026780](https://github.com/onceccc/once-harness/actions/runs/46174026780)）；新增 `npm run smoke:real` 真实模型验收脚本。
- **2026-11-29**：`smoke:real` 增加 DeepSeek（OpenAI 兼容，`api.deepseek.com`）与 `includeUsage` 开关；新增 1 个测试。
- **2026-11-29**：真实模型验收通过（DeepSeek `openai/deepseek-chat`：read_file → edit_file → shell，测试 OK 2，turn stop）；M1 阶段门关闭，进入 M2。
- **2026-11-29**：完成 M2-01 插件生命周期与 drain（状态机、在途操作、wait/abort、dispose 超时、store force、`plugins.changed`），新增 13 个测试；本地 `npm run verify` 全绿，待双平台 CI。
- **2026-11-29**：完成 M2-02 热启停与 reload（enable/disable/reload、活跃 turn force、ESM mtime 刷新、store reload），新增 7 个测试；本地 178 个测试全绿。
- **2026-11-29**：新增 `@once/protocol` 并完成 M2-03 插件管理协议（initialize/admin、plugin.*、通知、错误码），新增 7 个测试；本地 185 个测试全绿。
- **2026-11-29**：M2-01..M2-03 双平台 CI 通过（[run 46179798685](https://github.com/onceccc/once-harness/actions/runs/46179798685)），三项状态转为 ✅。
- **2026-11-29**：完成 M2-04 WS 守护进程与 attach（token/Origin、endpoint 0600、单写者、CLI serve/attach），新增 5 个传输测试与 CLI 参数测试；本地 192 个测试全绿。
- **2026-11-29**：M2-04 双平台 CI 通过（[run 46181024642](https://github.com/onceccc/once-harness/actions/runs/46181024642)），状态转为 ✅。
- **2026-11-29**：完成 M2-05 会话订阅与审批路由（session/turn/tools/command、快照 pendingApproval、审批首响获胜与断线拒绝、WS 回包），新增 7 个测试；本地 199 个测试全绿。
- **2026-11-29**：M2-05 双平台 CI 通过（[run 46182044411](https://github.com/onceccc/once-harness/actions/runs/46182044411)），状态转为 ✅。
- **2026-11-29**：完成 M2-06 安装与配置边界（npm 参数数组/lockfile、内置插件保护、`config.set`、协议 install/remove），新增 4 个测试；本地 203 个测试全绿。
- **2026-11-29**：M2-06 双平台 CI 通过（[run 46182697086](https://github.com/onceccc/once-harness/actions/runs/46182697086)），状态转为 ✅。
- **2026-11-29**：完成 M2-07 SDK 与一致性测试（createTestKernel、runPluginConformanceTests），新增 6 个测试；本地 209 个测试全绿。
- **2026-11-29**：M2-07 双平台 CI 通过（[run 46183182226](https://github.com/onceccc/once-harness/actions/runs/46183182226)），状态转为 ✅。
- **2026-11-29**：完成 M2-08 MCP Bridge（stdio JSON-RPC、tools 发现/调用、注解映射、reload 与 killTree），新增 4 个测试；本地 213 个测试全绿。
- **2026-11-29**：M2-08 双平台 CI 通过（[run 46183684708](https://github.com/onceccc/once-harness/actions/runs/46183684708)），状态转为 ✅。
- **2026-11-29**：完成 M2-09 CLI 插件命令（运行中宿主优先、嵌入式回退、`--force`），新增 args 测试与 smoke；本地 214 个测试全绿。
- **2026-11-29**：M2-09 双平台 CI 通过（[run 46184162030](https://github.com/onceccc/once-harness/actions/runs/46184162030)），状态转为 ✅。
- **2026-11-29**：完成 M2-10 验收套件（§14 十条）与官方插件一致性测试，新增 11 个测试；本地 226 个测试全绿。
- **2026-11-29**：M2-10 双平台 CI 通过（[run 46184844274](https://github.com/onceccc/once-harness/actions/runs/46184844274)）；M2 阶段门关闭，插件 API 与协议冻结，进入 M3。
- **2026-11-29**：创建并推送阶段 tag `v0.2.0`。
- **2026-11-29**：完成 M3-01 Electron 薄壳与宿主监管（utilityProcess 宿主、CJS→ESM 引导、崩溃重启/退避、沙箱渲染层、最小 preload），新增 13 个测试与真实 Electron 冒烟；本机 `npm run verify` 通过。
- **2026-11-29**：M3-01 双平台 CI 通过（[run 46220762618](https://github.com/onceccc/once-harness/actions/runs/46220762618)，macOS 35s、Windows 1m29s），X-05 安全清单关闭。
- **2026-11-29**：完成 M3-02 对话客户端（`app://once`、会话/流式/工具卡/审批 diff/插件状态/seq 去重/重连快照），新增 15 个客户端测试与完整 UI 冒烟；本机 `npm run verify` 通过。
- **2026-11-29**：M3-02 双平台 CI 通过（[run 46221924479](https://github.com/onceccc/once-harness/actions/runs/46221924479)，macOS 26s、Windows 1m21s）。
- **2026-11-29**：完成 M3-03 桌面打包（staging、asar/unpack、图标、dmg/NSIS、安装冒烟）；本机 packaged 与 DMG 安装冒烟通过。
- **2026-11-29**：M3-03 双平台 CI 通过（[run 46222712065](https://github.com/onceccc/once-harness/actions/runs/46222712065)：macOS 1m21s、Windows 3m14s，含打包与安装冒烟）。
- **2026-11-29**：完成 M3-04 签名/公证流水线与验证脚本（unsigned 报告明确）；真实证书 secrets 待配置。
- **2026-11-29**：完成 M3-05 桌面端到端（两会话、允许/拒绝、切换、SIGKILL 重启恢复），开发态与 DMG 安装路径均通过。
- **2026-11-29**：M3-05 双平台 CI 通过（[run 46224712802](https://github.com/onceccc/once-harness/actions/runs/46224712802)：macOS 1m18s、Windows 3m29s，含安装包端到端）。
- **2026-11-29**：完成 M3-06 发布流水线（tag 版本注入、安装冒烟、checksum、release notes、draft release）；本机脚本验证通过，待首次 tag 运行。
- **2026-11-29**：完成 M3-07 用户文档（安装/模型/插件/排障），并修复用户级 `cwd` 配置被忽略；新增 1 个 host 测试。
- **2026-11-29**：M3-07 双平台 CI 通过；发布脚本增加 UTF-8 输出与 signed/unsigned 识别测试。
- **2026-11-29**：首次 `v0.3.0` tag 运行在 macOS 上暴露会话列表落盘竞态；修复 `mergeSessionSummaries` 并新增测试，准备重新打 tag。
- **2026-11-29**：第三次 tag 运行双平台打包与安装冒烟成功；draft release job 因 Actions 额度未启动，用同 run artifacts 创建 draft release（dmg/setup/checksums，unsigned 明确）。修复 artifact 目录扁平化与空签名变量后需额度恢复复跑。
- **2026-11-29**：M3 阶段门条件满足，tag `v0.3.0`；M3-04 与 M3-06 的自动化补跑待证书/Actions 额度。
- **2026-11-29**：仓库转为公开并改用 GitHub Ruleset 保护 `main`（必需 PR、必需双平台 `verify`、禁止强推与删除）；ci 改为只在 main 与 PR 触发、PR 只跑 verify、打包移到合并后与 tag；`v0.3.0` 复跑通过，release 流水线自动创建 draft release，M3-06 关闭；启用 secret scanning、Dependabot 与 CodeQL。
- **2026-11-29**：消除 4 处 ReDoS 正则回溯（policy 的 rm 规则改分词扫描，shell 扩展名判断与两个 Provider 的 baseUrl 去尾斜杠改索引扫描），新增 2 个测试，CodeQL 告警清零；`protect-main` 增加 `code_scanning` 规则（high 及以上告警禁止合并）。
- **2026-11-29**：PR 恢复打包验证——打包与安装冒烟重新纳入 PR CI，使 staging/asar/dmg/NSIS 与安装后启动的回归也能挡住合并；ci 在 PR 与 main 上口径一致。
- **2026-11-29**：完成 M4-01 系统钥匙串：`@once/platform` keychain（macOS `security` stdin / Windows `PasswordVault`）、宿主 `${keychain:NAME}` 插值（env 回退告警）、CLI `once keychain set/get/delete`、`config.get` 凭据脱敏；新增 8 个测试；首次 CI 暴露 Windows `powershell -Command -` 的多行块解析问题，改为单行语句 + CRLF 后双平台通过。
- **2026-11-29**：M4-01 双平台 CI 通过（[run 46241586882](https://github.com/onceccc/once-harness/actions/runs/46241586882)），Windows `PasswordVault` 真实往返验证通过；PR #26 已合并。
- **2026-11-29**：完成 M4-06 边界加固：遍历扫描上限、Windows 长路径 `toLongPath`、UTF-16 明确报错、shell 合计输出上限与 `StringDecoder`、grep 正则/行长度上限；新增 5 个测试，本地 verify 通过。
- **2026-11-29**：M4-06 双平台 CI 通过（[run 46245490948](https://github.com/onceccc/once-harness/actions/runs/46245490948)），PR #27 已合并（`11f68d5`）。
- **2026-11-29**：完成 M4-05 审计导出插件（本地 JSONL、redacted/metadata、字段与形态脱敏、默认关闭、无网络），新增 6 个测试；本地 verify 通过，待双平台 CI。
- **2026-11-29**：M4-05 双平台 CI 通过（[run 46249126679](https://github.com/onceccc/once-harness/actions/runs/46249126679)）；修复新包 tsconfig paths 与私钥脱敏的 CodeQL 回溯告警，PR #28 已合并（`0223bec`）。
- **2026-11-29**：完成 M4-04 模型摘要压缩（`resolveProvider` 只读解析、可替换 `Summarizer`、超时/调用上限、失败回退、缓存含引擎），新增 6 个测试；本地 verify 通过，待双平台 CI。
- **2026-11-29**：M4-04 双平台 CI 通过（[run 46251716507](https://github.com/onceccc/once-harness/actions/runs/46251716507)），PR #29 已合并（`35cf8dd`）。
- **2026-11-29**：完成 M4-03 插件进程隔离（sidecar 子进程、NDJSON 协议、能力 API、环境变量白名单、崩溃隔离、shutdown/killTree），新增 7 个测试；本地 verify 通过，待双平台 CI。
- **2026-11-29**：M4-03 双平台 CI 通过（[run 46253237207](https://github.com/onceccc/once-harness/actions/runs/46253237207)），PR #30 已合并（`00c783d`）。
- **2026-11-29**：确认 v1 不采购代码签名证书（architecture D-17）：unsigned 降级发布，M3-04 真实签名与 M4-02 自动更新暂缓，不阻塞里程碑；恢复路径保留。
- **2026-11-29**：桌面模型选择与 API Key 引导：`models.list`、`session.setModel` / `session.model.changed`、`Provider.isConfigured?()`；输入框左侧模型下拉框（只列已配置 Provider），无已配置 Provider 或宿主因缺 Key 失败时自动弹出引导；main 写入系统钥匙串并只把 `${keychain:NAME}` 合并进用户配置后重启宿主；冒烟隔离 userData 与用户配置；新增 8 个测试，本地 `npm test`（303/303）、`npm run check`、`npm run smoke:desktop` 通过。
- **2026-11-29**：Phase 1 UI 插件平面：桌面拆为 UI shell + 内置 workbench，`index.html` 空启动器，默认模板迁到 `renderer/workbench/default.html`；新增 `UiHost`/`UiActions`/`UiWorkbench` 与渲染器注册表；只加载内置白名单，第三方 UI 明确不支持；新增 4 个测试，`npm test`（307/307）、`npm run smoke:desktop` 与 `npm run smoke:packaged` 通过。
- **2026-11-30**：内置 UI 插件包化：契约抽到 `@once/ui-sdk`（类型-only），默认 workbench/模板/样式移到 `plugins/ui-default`；桌面新增 `app://once/ui-plugins/<id>/...` 资产路由与 ESM 白名单解析；插件浏览器入口只含相对 import；`npm test`（310/310）、`npm run check`、dev 与 packaged smoke 通过。
- **2026-11-30**：修复 GHSA-g3hv-75wg-m249（CVE-2026-118764，minimatch ReDoS/DoS）：在根 `package.json` 用版本范围 overrides 将 electron-builder 传递依赖的 minimatch 9/10 固定到 `^11.0.1`；保留 glob/filelist 使用的 minimatch 3/5。`npm run verify`、`package:desktop:dir` 与 packaged smoke 通过。
- **2026-11-30**：桌面插件面板按 README 收敛并新增设置页：`plugin-docs.json` 改为 `{ docs, plugins }` 并在构建期跳过没有 README 的插件；11 个插件在 `harness.config` 声明可配置字段；插件行齿轮打开设置表单，preload → main 按目录与类型校验后合并写入 `~/.once/config.json` 并重启宿主；新增 `apps/desktop/src/settings/plugin-settings.ts` 与 4 个测试；`npm test`（314/314）、`npm run check`、`npm run smoke:desktop` 通过。
