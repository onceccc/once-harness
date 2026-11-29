# 系统总览

一句话：**内核提供机制，宿主提供装配与 IO，发行版提供默认策略，插件提供能力，客户端只通过协议观察与交互。**

> 契约以 [architecture.md](../architecture.md) 为准。本文只解释实现中如何落地这些概念。

---

## 1. 五个角色

| 角色 | 当前实现 | 职责 | 可替换性 |
| --- | --- | --- | --- |
| 内核 | `@once/kernel` | 消息、事件、钩子、注册表、调度、循环、会话折叠 | 不可替换 |
| 插件 SDK | `@once/plugin-sdk` | 对插件作者的唯一出口：契约 re-export、`definePlugin` | 契约稳定后只增不改 |
| 宿主 | `@once/host` | 配置、插件装载、生命周期/drain、审批桥、日志、ID/时间注入 | 可整体替换 |
| 协议 | `@once/protocol` | JSON-RPC、initialize/admin、插件管理、后续会话订阅与审批路由 | 可换传输/客户端 |
| 发行版 | 当前为 `@once/host/demo` 的内存发行版；M1 起是 `plugins/*` 组合 | 一组默认插件 + 默认配置 | 可定制 |
| 客户端 | `@once/cli`；`@once/desktop`（M3-01 薄壳 + M3-02 对话客户端） | 提交输入、展示事件、响应审批 | 任意多个 |

平台层 `@once/platform` 是宿主与插件共用的差异收敛层；它既不是内核也不是客户端。

---

## 2. 分层与依赖

```text
apps/cli / desktop ──▶ packages/protocol ──▶ packages/host ──▶ packages/kernel
                                                   │                 ▲
                                                   ├──▶ packages/platform
                                                   └──▶ packages/host/demo（M0 演示插件）

插件（M1 起） ──▶ packages/plugin-sdk ──▶ packages/kernel
             └──▶ packages/platform
```

内嵌模式（当前 CLI）可以直接使用宿主；远程/桌面客户端只通过协议。host / kernel 不得 import protocol。

硬规则：

- 内核不 import 宿主、插件、平台；不出现 `node:*`、`process`、第三方依赖。
- 插件只依赖 `@once/plugin-sdk`（契约）与可选的 `@once/platform`；不 import 其它插件内部模块。
- 宿主知道插件与内核；内核不知道宿主。
- 客户端不接触内核对象，只消费事件与审批请求（M2 起换成 JSON-RPC，当前 CLI 以宿主回调形态存在）。

---

## 3. 一个 turn 的生命周期

```text
client.submit(text)
  └─ harness.runTurn
       ├─ emit turn.started (durable) → 折叠为 user 消息
       ├─ loop:
       │    ├─ session.buildContextDraft() + hooks.context.build
       │    ├─ registry.resolveProvider(model)
       │    ├─ provider.stream() → text/reasoning/tool 增量（transient）
       │    ├─ emit message.committed (durable)
       │    ├─ 若有 tool_call:
       │    │    ├─ tool.requested / tool.decided (durable)
       │    │    ├─ 审批（ask 时）
       │    │    ├─ 执行（只读并行 / 写串行、超时、截断）
       │    │    └─ tool.completed (durable) → 折叠为 tool 消息
       │    └─ 无 tool_call → finish stop
       └─ emit turn.finished (durable) → 会话回到 idle/interrupted
```

循环里只有编排，没有权限、压缩、提示词或存储的分支：

- 提示词/压缩 → `context.build` 钩子
- 权限 → `tool.before` 钩子 + 内核审批
- 持久化 → 宿主订阅 durable 事件后写入 store
- 工具/模型能力 → 插件注册

---

## 4. 事件与状态

- **唯一事实来源**是 durable 事件：`session.created`、`session.model.changed`、`turn.started`、`message.committed`、`tool.requested`、`tool.decided`、`tool.completed`、`turn.finished`。
- transient 事件只服务 UI：`text.delta`、`reasoning.delta`、`tool_call.start`、`tool_call.delta`，插件自定义的 `plugin:*`（durable 与否由插件声明），以及宿主级的 `plugins.changed`（`sessionId` 为空串，携带插件状态与当前能力名）。
- 每个事件带 `seq`（会话内单调）、`at`、`sessionId`、可选 `turnId`、`durable`。
- 会话消息历史 = durable 事件的折叠结果。重放按 `seq` 排序，未知类型忽略。
- 半截 turn（有 assistant 工具调用但没有 `tool.completed`）在重放时补 `isError` 结果，不自动重试工具。
- 存储中的未知事件只出现在 `StoredEvent` 边界；实时总线只产生已知事件。

细节见 [modules/kernel.md](modules/kernel.md#4-会话与重放) 与 [plugin-api-reference.md](plugin-api-reference.md#5-事件)。

---

## 5. 钩子

8 个钩子，按 `priority` 升序、同优先级按注册顺序执行；`context.build`、`tool.before` 顺序执行且不允许并行。

| 钩子 | 用途 | 失败策略 |
| --- | --- | --- |
| `session.start` / `session.end` | 初始化/清理会话级资源 | 记日志 |
| `turn.start` / `turn.end` | turn 级观察 | 记日志 |
| `context.build` | 增删系统段、压缩消息、过滤工具白名单 | 记日志并跳过该插件 |
| `tool.before` | 返回 allow / ask / deny | **异常即拒绝** |
| `tool.after` | 审计、指标 | 记日志 |
| `approval.resolved` | 记住会话级授权、审计 | 记日志 |

`tool.before` 的聚合顺序固定为 `deny > ask > allow`；没有任何判定时内核默认 `ask`。插件不能用一个 `allow` 放宽另一个插件的 `deny`。

---

## 6. 插件贡献与生命周期

三类贡献，没有第四类：

| 贡献 | 注册 | 当前状态 |
| --- | --- | --- |
| 能力 | `registerTool` / `registerProvider` / `registerCommand` | M0 支持 |
| 拦截与观察 | `on(hook)` / `subscribe(event)` | M0 支持 |
| 宿主服务 | `registerStore` | 契约与注册表支持，宿主选择逻辑 M1 |

内核提供的是**机制**：

1. `createPluginContext(id, ...)` 开启 registry / hooks / events 三处暂存。
2. `setup` 期间的注册只进暂存区，外界看不到半成品。
3. `commitPlugin(id)` 先校验冲突再一次性提交；任一冲突则整体不生效。
4. `revokePlugin(id)` 撤销全部贡献并反序执行 `onDispose`。
5. `suspendPlugin(id, true)` 让工具解析、钩子、订阅立即忽略该插件（M2 drain 的基础）。

宿主负责生命周期策略（M2-01）：

```text
discovered → loading → active → draining → unloaded
                  ↘ failed

drain：suspend → 等待/中止在途（tool/provider/command/hook）
     → plugin.dispose() → revokePlugin（onDispose）→ unloaded
```

- 内核只计数在途操作并发 abort 信号（`PluginOperations`）；wait/abort 的选择、超时与 store 特例都在宿主。
- 每个阶段都可按插件覆写 `setupTimeoutMs` / `drainTimeoutMs` / `disposeTimeoutMs`。
- `enable` / `disable` / `reload` 已在宿主实现（M2-02）：disable = drain；enable 复用装载来源重新 setup；reload 默认拒绝活跃 turn，`force` 先中止 turn 再重载；包插件通过入口 URL 的 mtime 查询刷新 ESM 缓存。
- JSON-RPC 的 `plugin.*` 方法推送属于 M2-03；CLI 插件命令属于 M2-09。
- 插件之间没有硬依赖；缺同伴时通过 `ctx.inspect()` 发现并降级。

---

## 7. 不变量（违反即架构退化）

1. 内核零 IO：无 `node:*`、无 `process.env`。
2. 内核不 import 插件或宿主。
3. 模型只能通过 Tool 影响世界，没有 eval 逃逸口。
4. 循环不含策略分支。
5. 状态变化必须先产生 durable 事件。
6. 平台差异只在 `@once/platform`（当前唯一允许读取 `process.platform` 的源码位置）。
7. 契约只增不改；破坏性变更提升 `apiVersion`。
8. 一切贡献可撤销，且都带 owner。

自动化：

- `scripts/check-kernel.mjs` 检查 1、2、内核体量预算与 6。
- `scripts/check-knowledge.mjs` 检查知识库覆盖。
- 3、4、5、7、8 由代码评审 + 测试保障；改动内核时对照 [modules/kernel.md](modules/kernel.md#8-不变量与预算)。

---

## 8. 当前能力边界（M0 → M1）

已实现：

- **M0**：内核闭环、Mock Provider、内存发行版、CLI、内存插件装载、静态门禁、双平台 CI。
- **M1-01**：`@once/platform` —— shell 探测与回退、进程树终止、路径逃逸/长路径、EOL 保留、UTF-8 编解码与环境；双平台单测。
- **M1-09**：`@once/plugin-store-jsonl` —— append-only JSONL、单写者锁与 stale 接管、崩溃半行容错、list/replay 恢复。
- **M1-10**：宿主配置分层与信任边界、`${env:VAR}` 插值、ESM 插件 manifest 校验与装载、store 选择、durable 事件批量落盘、resume。
- **M1-04**：`@once/plugin-tools-fs` —— read/write/edit/glob/grep、路径防空、EOL/BOM、diff preview。
- **M1-05**：`@once/plugin-tools-shell` —— 自动 shell、UTF-8、退出码、超时与进程树终止。
- **M1-06**：`@once/plugin-policy-default` —— 只读放行、写入询问、高危拒绝、按会话授权。
- **M1-07**：`@once/plugin-prompt-default` —— 系统段、cwd、平台；`ContextDraft.cwd` 契约补充。
- **M1-11**：CLI 配置加载、默认发行版、`--plugin`、`session list/resume`、diff 审批与恢复历史展示。
- **M1-02 / M1-03**：Anthropic 与 OpenAI 兼容 Provider（SSE、工具/推理增量、usage、abort）。
- **M1-08**：上下文预算（提取式压缩视图、按 seq 缓存、日志不变）。
- **M1-12**：端到端验收（真实工具读改测、拒绝、崩溃修复、压缩、缺插件降级）。
- **M2-01**：插件生命周期与 drain —— 状态机、setup/dispose 超时、迟到注册隔离、在途工具/Provider/命令的 wait/abort、store flush 与 force、`plugins.changed` 事件。
- **M2-02**：热启停与 reload —— `enablePlugin` / `disablePlugin` / `reloadPlugin`、活跃 turn 默认拒绝与 force 中止、ESM 入口 mtime 刷新、store reload 重新 init。
- **M2-03**：`@once/protocol` —— JSON-RPC 信封、initialize/admin、plugin.list/enable/disable/reload、`plugins.changed` 通知；install/remove/config.set 返回结构化未支持错误，留给 M2-06。
- **M2-04**：WS 守护进程与 attach —— `createWsServer`（127.0.0.1、token、Origin、endpoint 0600、单写者检测）、`ProtocolClient`、CLI `serve` / `attach`。
- **M2-05**：会话订阅与审批路由 —— `session.*`、`turn.*`、`tools.list`、`command.invoke`、快照 `pendingApproval`、`approval.request/cancelled` 首响获胜与断线拒绝。
- **M2-06**：配置信任与安装边界 —— npm 参数数组安装/删除、`<dataDir>/plugins` lockfile、内置插件不可删、`config.set` 返回 `requiresReload`、`PluginStatus.builtin`。
- **M2-07**：Plugin SDK 与一致性测试 —— `createTestKernel`、`createEchoProvider`、`runPluginConformanceTests`（清单/setup/钩子取消/dispose/卸载/冲突）。
- **M2-08**：MCP Bridge —— stdio JSON-RPC、initialize/tools.list/tools.call、注解映射、审批复用、reload 重新 spawn 与 `killTree` 清理。
- **M2-09**：CLI 插件命令 —— `once plugin list/add/remove/enable/disable/reload`，优先连接运行中的宿主，否则一次性嵌入式宿主。
- **M2-10**：热插拔验收套件 —— architecture §14 十条在 `m2-acceptance.test.ts` 全自动化；官方插件通过 SDK 一致性测试。
- **M3-01**：`@once/desktop` —— Electron main + `utilityProcess` 宿主监管、内部启动 IPC、崩溃重启/退避、渲染层沙箱与 CSP、最小 preload；真实 Electron 冒烟覆盖崩溃重启与重连。
- **M3-02**：桌面对话客户端 —— `app://once` 安全加载、会话列表/新建/恢复、流式文本与推理、工具卡、审批 diff（once/session/拒绝）、插件状态、按 seq 去重与断线快照恢复。详见 [modules/desktop.md](modules/desktop.md)。
- **M3-03**：桌面打包 —— workspace 依赖物化 staging、electron-builder、asar + unpack、图标、dmg 与 NSIS；CI 在双平台运行安装冒烟（挂载 dmg / 静默安装 NSIS）。
- **M3-04..07**：签名/公证流水线与验证脚本、桌面端到端、tag 发布流水线（draft release + checksum）、用户文档。真实签名/公证证据待证书 secrets。
- **M4-01**：系统钥匙串 —— `@once/platform` 的 `keychainGet/Set/Delete`（macOS `security` / Windows `PasswordVault`），宿主 `${keychain:NAME}` 插值（缺失回退 env 并告警），CLI `once keychain set/get/delete`，`config.get` 凭据脱敏。
- **M4-06**：边界加固 —— glob/grep 遍历上限、Windows 长路径 `toLongPath`、UTF-16 明确报错、shell stdout+stderr 合计上限与 `StringDecoder`、grep 正则/行长度上限。
- **M4-05**：审计导出 —— `@once/plugin-audit-export` 把事件写入本地 JSONL，redacted/metadata 两种模式，字段名与常见凭据形态脱敏，默认关闭、无网络。
- **M4-04**：模型摘要压缩 —— `context-budget` 增加可替换 `Summarizer`：`createModelSummarizer` 通过 `ctx.resolveProvider` 调用当前 Provider，输入/输出/超时/调用次数均有上限，失败回退提取式；缓存键含引擎。
- **M4-03**：进程隔离 —— `@once/plugin-sidecar` 把插件放进子进程，NDJSON 协议代理工具/Provider/命令/钩子/事件；能力 API 与过滤后的环境变量，内核契约不变。

尚未实现（不要当成可用能力）：

- 真实签名/公证证据（证书 secrets 未配置；流水线与降级报告已实现）。
- 桌面 Markdown 渲染、工作目录选择器、插件启停按钮与设置界面。
- stdio 宿主传输（CLI/Electron 以外的协议传输）尚未实现。
- 项目级 `pluginsConfig` 仍整体忽略（安全默认）。
- 插件沙箱、自动更新（M4）。

下一步任务与依赖见 [roadmap.md](../roadmap.md) 与 [progress.md](../progress.md)。
