# once-harness 阶段性任务拆分

| 项目 | 内容 |
| --- | --- |
| 依据 | [architecture.md](architecture.md) v1.1 |
| 日期 | 2026-11-28 |
| 状态 | 执行基线 |
| 规模说明 | S / M / L 是相对工作量，不是工期承诺 |

使用方式：

- 任务按依赖顺序编号，ID 可直接用作 issue 标题。
- 每个任务完成的标准是「代码 + 测试 + 文档」，涉及平台的必须在 macOS 与 Windows 各跑一遍。
- 每个阶段末尾有退出清单；**清单不全绿，不进入下一阶段**。
- 契约变更（事件、钩子、协议、插件 API）必须先改 `architecture.md`，再改代码。

---

## 0. 阶段总览

```text
M0 内核闭环 ──▶ M1 最小可用发行版 ──▶ M2 运行时插件系统 ──▶ M3 桌面与分发 ──▶ M4 可选增强
```

| 阶段 | 主题 | 关键产出 | 退出条件 | 依赖 |
| --- | --- | --- | --- | --- |
| M0 | 内核闭环 | 纯内核 + 宿主 + CLI + Mock Provider + 内存发行版 | 双平台跑通「模型 → 工具 → 回灌 → 结束」；不变量门禁生效 | — |
| M1 | 最小可用发行版 | 真实 Provider、文件/命令工具、策略审批、JSONL 恢复、上下文预算 | 双平台完成「读取 → 修改 → 跑测试」；拒绝后继续；崩溃可恢复 | M0 |
| M2 | 运行时插件系统 | 启停/重载/drain、插件管理协议、WS 宿主、MCP、SDK | 第 14 节 10 条可插拔验收全绿；插件 API 冻结 | M1 |
| M3 | 桌面与分发 | Electron 薄壳、对话客户端、双端安装包、发布流水线 | dmg/NSIS 安装可用；界面只走协议；重启可恢复 | M2 |
| M4 | 可选增强 | 钥匙串、自动更新、插件隔离、摘要压缩等 | 按需启用，不阻塞 M3 发布 | M3 |

---

## 1. 贯穿所有阶段的工作

| ID | 任务 | 规模 | 依赖 | 交付 / 验收 |
| --- | --- | --- | --- | --- |
| X-01 | CI 双平台矩阵 | S | M0-01 | macOS + Windows 执行 typecheck / test / build；缓存依赖；失败可定位 |
| X-02 | 不变量静态门禁 | M | M0-02 | 扫描 kernel 的 `node:*`、`process.platform`、反向 import；LOC 预算检查；违规即失败 |
| X-03 | 协议契约测试 | M | M2-05 | `initialize`、版本校验、会话快照、审批首响、断线重连的客户端夹具 |
| X-04 | 插件一致性测试 | M | M2-07 | SDK 提供 `runPluginConformanceTests`；官方插件与示例插件全部通过 |
| X-05 | 安全清单 | M | M1-10 / M2-03 / M3-01 | 项目配置信任边界、admin 能力、凭据不落日志、审批不可绕过、单写者 |
| X-06 | 文档与决策记录 | S | 持续 | 架构变更同步更新；新增取舍写入 architecture.md 第 13 节 |

---

## 2. M0：内核闭环

目标：不接真实模型、不读写真实文件，也要证明循环、调度、事件、重放是对的。

| ID | 任务 | 规模 | 依赖 | 交付 / 验收 |
| --- | --- | --- | --- | --- |
| M0-01 | 工程底座与包边界 | S | — | npm workspaces、strict TS/ESM、包骨架、`verify`/`build` 脚本；mac/win CI 空跑通过；明确 kernel 只能被 host / plugin-sdk 依赖 |
| M0-02 | 内核契约 | M | M0-01 | 消息、SessionView、事件信封、Provider、Tool、Hook、Decision、ContextDraft、JSON Schema 子集类型；零 IO |
| M0-03 | 注册表与钩子总线 | M | M0-02 | owner 标记、不可变快照、暂存/提交/撤销、priority、`tool.before` fail-closed、`subscribe`；冲突与撤销单测 |
| M0-04 | 会话折叠与重放 | M | M0-02 | durable 事件折叠、seq/status、user/assistant/tool 消息、半截 turn 修复；重放夹具产生一致历史 |
| M0-05 | 工具调度 | L | M0-03, M0-04 | schema 子集校验、工具白名单、权限聚合、审批回调、只读并行/写串行、超时竞速、截断、结构化错误；失败模型全覆盖 |
| M0-06 | 主循环与 Mock Provider | L | M0-04, M0-05 | 索引式流组装、工具调用 JSON、maxSteps、abort、`turn.finished`；脚本化「文本 → 工具 → 文本」闭环 |
| M0-07 | CLI 内嵌宿主 | M | M0-06 | `once chat` / `once run`、终端审批、内存发行版（echo / policy / prompt）；双平台脚本冒烟 |
| M0-08 | 内核测试与门禁 | M | M0-07 | 覆盖正常/工具错/拒绝/取消/步数/重放/白名单/超时；静态扫描接入 CI；内核零运行时依赖 |

### M0 退出清单

- [ ] Mock Provider 驱动的「文本 → 工具 → 最终文本」在 macOS 与 Windows 都跑通。
- [ ] 工具报错、权限拒绝、用户取消、步数上限、超时都不会挂死循环。
- [ ] 事件重放能还原消息历史，半截 turn 被修复。
- [ ] 模型调用白名单外的工具被拒绝。
- [ ] 内核无 `node:*`、无第三方依赖、无插件反向 import。
- [ ] CI 双平台绿。

---

## 3. M1：最小可用发行版

目标：默认发行版能完成真实编码任务；所有默认能力仍然是可移除的插件。

| ID | 任务 | 规模 | 依赖 | 交付 / 验收 |
| --- | --- | --- | --- | --- |
| M1-01 | platform 包 | M | M0-01 | shell 探测、`killTree`、路径、EOL 保留、UTF-8；双平台单测 |
| M1-02 | Anthropic Provider | L | M0-06 | 流式文本/推理/工具增量、usage、abort、错误映射、ModelInfo；录制夹具契约测试 |
| M1-03 | OpenAI 兼容 Provider | L | M0-06 | 同 M1-02；正确处理 tool role 与工具结果翻译 |
| M1-04 | 文件工具插件 | L | M0-05, M1-01 | read/write/edit/glob/grep；路径逃逸防护、大小上限、EOL 保留、`readOnly` 标注、diff preview |
| M1-05 | Shell 工具插件 | M | M0-05, M1-01 | 自动 shell、cwd/env、UTF-8、超时、`killTree`、截断、风险标注 |
| M1-06 | 默认策略插件 | M | M0-05 | 只读放行、写入询问、命令询问、高危拒绝；ask/allow/deny 模式；`approval.resolved` 记住会话授权 |
| M1-07 | 默认提示词插件 | S | M0-06 | 系统段、cwd/平台段、工具使用约束；移除后不影响循环运行 |
| M1-08 | 上下文预算插件 | M | M0-06, M1-02 | token 估算、阈值触发、压缩视图、按 seq 缓存、插件事件；禁用后回传完整历史 |
| M1-09 | JSONL 存储与恢复 | L | M0-04, M0-06, M1-01 | append/load/list、单写者锁、stale lock 接管、批量串行、resume、崩溃修复；双平台测试 |
| M1-10 | Host 配置与基础装载 | M | M0-07, M1-01 | 用户/项目配置优先级、env 插值、插件解析、setup 原子提交、失败隔离、审批桥 |
| M1-11 | CLI 审批与恢复体验 | M | M1-06, M1-09, M1-10 | diff 预览、拒绝后继续、`--yes` 走策略配置、`session list/resume` |
| M1-12 | M1 端到端验收 | M | M1-02..M1-11 | 双平台「读取 → 修改 → 跑测试」；拒绝；杀进程恢复；压缩视图；启动时移除插件降级不崩溃 |

### M1 退出清单

- [ ] 真实模型驱动下完成一次「读取 → 修改 → 运行测试」闭环。
- [ ] 写入与命令默认需要审批；拒绝后模型收到结构化错误并继续。
- [ ] 进程被杀后能恢复会话，半截 turn 不导致下一次请求失败。
- [ ] 长会话触发压缩视图，事件日志与完整历史不被改写。
- [ ] 启动配置中缺少任意一个默认插件时，行为退化而不是宿主崩溃。
- [ ] macOS 与 Windows CI 全绿。

---

## 4. M2：运行时插件系统

目标：从「启动时可配置」升级为「运行时真可插拔」；冻结插件 API 与协议。

| ID | 任务 | 规模 | 依赖 | 交付 / 验收 |
| --- | --- | --- | --- | --- |
| M2-01 | 插件生命周期与 drain | L | M1-10, M0-03 | 状态机、setup 超时、暂存原子提交、drain wait/abort、dispose 超时、失败隔离；在途工具/Provider/命令/Store 行为确定 |
| M2-02 | 热启停与 reload | L | M2-01 | enable/disable/reload、ESM 缓存刷新、活跃 turn 默认拒绝 / force 中止、Store 特例、`plugins.changed` |
| M2-03 | 插件管理协议 | M | M2-02 | `initialize`、plugin.list/enable/disable/reload/install/remove、admin 能力、`config.set` 返回 reloadRequired |
| M2-04 | WS 守护进程与 attach | L | M2-03 | `once serve`、127.0.0.1 + token + Origin、`host.json`、CLI attach、单写者锁 |
| M2-05 | 会话订阅与审批路由 | M | M2-03, M2-04 | `session.subscribe` 快照（含 pendingApproval）、seq 续传、断线重连、审批首响获胜、断开重路由 |
| M2-06 | 配置信任与安装边界 | M | M2-01, M2-03 | 用户/项目配置分层、项目不可引入代码、effective 状态、npm 参数数组、lockfile、内置插件不可删 |
| M2-07 | Plugin SDK 与一致性测试 | M | M0-02, M2-01 | `definePlugin`、契约 re-export、`createTestKernel`、`runPluginConformanceTests` |
| M2-08 | MCP Bridge | L | M2-01, M2-07, M0-05 | stdio JSON-RPC、list/call、schema 收敛、setup 内发现、审批、reload 刷新、子进程清理 |
| M2-09 | CLI 插件命令 | S | M2-03, M2-04 | `plugin list/add/remove/enable/disable/reload`；无宿主时一次性嵌入式宿主 |
| M2-10 | 热插拔验收套件 | L | M2-01..M2-09 | architecture.md 第 14 节 10 条全部自动化，macOS 与 Windows 全绿 |

### M2 退出清单

- [ ] 运行中禁用 `tools-shell`，下一轮工具列表立即变化；在途调用按 wait/abort 结束。
- [ ] 运行中 reload Provider，下一轮使用新配置；活跃 turn 默认拒绝或明确中止。
- [ ] 缺少协作插件时，依赖方通过 `inspect()` 发现并降级，宿主与其他会话不受影响。
- [ ] 插件 setup 抛错或超时，宿主仍启动，`plugin.list` 显示 failed 与 lastError。
- [ ] MCP 工具与内置工具走同一注册、审批、审计路径。
- [ ] SDK 一致性测试可被第三方插件直接使用。
- [ ] 插件 API、事件、JSON-RPC 方法冻结；后续只增不改。

---

## 5. M3：桌面与分发

目标：把内核装进桌面应用，但桌面不含任何业务逻辑。

| ID | 任务 | 规模 | 依赖 | 交付 / 验收 |
| --- | --- | --- | --- | --- |
| M3-01 | Electron 薄壳与宿主监管 | L | M2-04, M2-05 | main + utilityProcess、窗口、宿主重启、endpoint/WS、安全设置、崩溃恢复 |
| M3-02 | 对话客户端 | L | M3-01 | 会话列表、流式消息、工具卡、审批 diff、插件状态、重连快照；renderer 无 Node 权限 |
| M3-03 | 桌面打包 | M | M3-02 | electron-builder、appId、图标、dmg / NSIS、asar/unpack、插件路径、安装冒烟 |
| M3-04 | 签名与公证 | M | M3-03 + 证书 | macOS 公证、Windows 签名、CI secrets；未签名构建的降级说明 |
| M3-05 | 桌面端到端 | M | M3-02, M3-03 | 启动、会话、审批、拒绝、宿主重启重连、会话恢复 |
| M3-06 | 发布流水线 | M | M3-03, M3-04 | tag 触发、产物上传、checksum、release notes、draft release |
| M3-07 | 用户文档 | S | M3-03..M3-06 | 安装、配置、插件安装/启停、常见故障 |

M3 的桌面范围限定为 **Agent 对话客户端**：会话列表、流式消息、工具调用卡、审批 diff、插件状态。代码编辑器、文件树、LSP 不在 v1 范围内；文件操作由工具和外部编辑器完成。若后续要做 IDE，应作为新的客户端，而不是往 Electron 主进程里加业务逻辑。

### M3 退出清单

- [ ] dmg 与 NSIS 安装后可直接启动，首次配置可完成。
- [ ] 界面所有业务动作都通过协议完成，renderer 无 Node 能力。
- [ ] 宿主崩溃后 main 能重启，客户端重连拿到快照，会话可恢复。
- [ ] 安装包与 release 产物可复现，签名状态明确。
- [ ] 用户文档覆盖安装、插件管理、排障。

---

## 6. M4：可选增强

| ID | 任务 | 规模 | 依赖 | 交付 / 验收 |
| --- | --- | --- | --- | --- |
| M4-01 | 钥匙串插件 | M | M1-02 | macOS Keychain / Windows Credential Manager；env 回退告警；不落日志 |
| M4-02 | 自动更新 | M | M3-06 | 双平台更新通道、失败回滚、关闭开关 |
| M4-03 | 插件进程隔离 | XL | M2-01 | sidecar 宿主 + 能力 API + 协议注册；内核契约不变 |
| M4-04 | 模型摘要压缩 | M | M1-08 | `ModelSummarizer`、缓存、成本上限；可替换默认提取式摘要 |
| M4-05 | 审计导出与可选遥测 | S | M2-05 | 事件导出、脱敏、默认关闭 |
| M4-06 | 性能与边界加固 | M | M1-04, M1-05 | 大文件/搜索上限、长路径、编码边界、内存占用 |

M4 不阻塞 M3 发布。每项都必须是独立插件或独立开关，不能反向污染内核。

---

## 6.1 M5：客户端 UI 插件平面

目标：桌面启动器只保留窗口、进程、安全与资产路由；布局与渲染由 UI workbench 通过 `UiHost` 契约接管。内核与宿主不感知 UI。

| ID | 任务 | 状态 | 交付 / 验收 |
| --- | --- | --- | --- |
| M5-01 | UI shell + 内置 workbench 插件包 | ✅ | `client/app.ts` 只管协议/折叠/审批/动作；契约在 `@once/ui-sdk`；默认 workbench、模板与样式在 `plugins/ui-default`；桌面仅保留白名单与 `/ui-plugins/...` 资产路由 |
| M5-02 | 渲染器注册表 | ✅ | `@once/ui-sdk` 的 `EntryRendererRegistry`：entry kind、优先级、异常回退、注销；默认 `user`/`assistant`/`tool` 渲染器；会话视图同时暴露保序 `messages` 与派生 `timeline` |
| M5-03 | 内置布局变体与选择 | ⬜ | 多个内置 workbench / 渲染变体；配置选择与失败回退；不加载第三方代码 |
| M5-04 | 第三方 UI 插件加载 | 🟡 | Phase 1 已有内置 `app://once/ui-plugins/<id>/...` 资产路由与白名单；待补用户目录 `harness.ui` 清单扫描、`realpath` 校验、UI-only 插件生命周期 |
| M5-05 | 第三方 UI 隔离与信任 | ⬜ | 独立 origin/独立文档 + 序列化桥；审批与密钥界面的受信任策略；一致性测试与坏插件冒烟 |

Phase 1 退出条件：内置 workbench 可替换、模板缺失不 brick、审批无 workbench 时按拒绝兜底、desktop 测试与 Electron 冒烟通过。第三方 UI 在 M5-05 完成前不得开放。

---

## 7. 关键路径与并行建议

关键路径：

```text
M0-02 ─▶ M0-03/M0-04 ─▶ M0-05 ─▶ M0-06 ─▶ M1-09 ─▶ M2-01 ─▶ M2-02 ─▶ M2-04/M2-05 ─▶ M3-01 ─▶ M3-02 ─▶ M3-03
```

可并行的 Lane：

| Lane | 起点 | 任务 |
| --- | --- | --- |
| 平台与工具 | M0-06 后 | M1-01 → M1-04 / M1-05 |
| Provider | M0-06 后 | M1-02 / M1-03 → M1-08 |
| 存储与恢复 | M0-04 后 | M1-09 → M1-11 |
| SDK 与生态 | M2-01 后 | M2-07 → M2-08 |
| 传输与协议 | M2-03 后 | M2-04 / M2-05 / M2-09 |
| 桌面 | M2-05 后 | M3-01 → M3-02 / M3-03 |

建议：

- **不要先做桌面**。M0–M1 在终端验证内核，避免 UI 问题掩盖内核问题。
- **平台层尽早做**。`detectShell`、`killTree`、EOL 是高频事故源，留到后面会变成分散补丁。
- **证书流程提前启动**。签名/公证等待期不阻塞编码，但要提前准备。
- **M2 结束冻结 API**。插件与协议一旦对外，只允许新增可选字段与方法。

---

## 8. 风险与前置事项

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| Windows shell / killTree / 编码差异 | 工具在 Windows 上不可用或残留进程 | M1-01 先行；CI 双平台；M1-05 用真实长任务验证 |
| 签名证书申请周期 | M3 发布被阻塞 | M1 阶段启动证书流程，M3 前完成 |
| Electron utilityProcess 的原生模块 ABI | 第三方插件加载失败 | 默认插件纯 JS；原生依赖走 sidecar 或按 ABI 构建 |
| 桌面用户没有 npm | 无法安装插件 | `plugin.install` 明确报错；M4 评估内置安装器 |
| 插件 API / 协议反复变更 | 生态与客户端返工 | M2 结束冻结；`apiVersion` + `protocolVersion` |
| 热卸载与在途调用竞态 | 工具悬挂或事件丢失 | M2-10 验收套件；drain 超时与 abort 明确 |
| 事件日志崩溃窗口 | 工具副作用重复 | 文档声明 at-least-once；写工具尽量幂等；M4 评估补偿 |
| 内核预算膨胀 | 回到旧版复杂度 | X-02 LOC 门禁；超预算先拆宿主 |
| 项目配置注入代码 | clone 仓库即执行 | 用户/项目配置分层；项目只能收紧；X-05 安全清单 |

---

## 9. 完成定义

### 单个任务

- [ ] 代码通过 typecheck 与测试。
- [ ] 涉及平台的改动在 macOS 与 Windows 都验证。
- [ ] 新增行为有对应测试；错误路径有结构化错误。
- [ ] 不违反 architecture.md 第 4.8 节不变量。
- [ ] 契约变更同步更新 architecture.md 与版本号。

### 单个阶段

- [ ] 阶段退出清单全绿。
- [ ] 有一个可复现的演示路径（命令或安装包）。
- [ ] 没有未关闭的 P0 缺陷。
- [ ] 文档、示例配置、排障说明同步。
- [ ] 打阶段 tag，下一阶段只在此基础上增量。
