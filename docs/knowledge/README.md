# once-harness 知识库

本知识库面向三类读者：

- **维护者**：理解内核与宿主的边界、不变量、失败模型，安全地修改现有实现。
- **扩展者**：在不污染内核的前提下增加能力、替换策略、接入新传输或新发行版。
- **插件作者**：按契约编写工具、Provider、策略、提示词、存储与 MCP 桥。

与其它文档的分工：

| 文档 | 作用 | 是否契约来源 |
| --- | --- | --- |
| [architecture.md](../architecture.md) | 架构基线、契约、不变量、决策 | ✅ 唯一契约来源 |
| [roadmap.md](../roadmap.md) | 阶段、任务、依赖与退出条件 | 计划来源 |
| [progress.md](../progress.md) | 当前做到哪、验证证据、偏差与下一步 | 状态来源 |
| **本文档目录** | 怎么理解、怎么维护、怎么扩展、怎么写插件 | 解释与操作指南 |

> 状态标记约定：**M0 已实现** 表示当前代码可用且有测试；**计划中** 或 **M1/M2/M3** 表示尚未实现，不要据此编写生产插件。

---

## 1. 阅读路径

| 你想做的事 | 建议顺序 |
| --- | --- |
| 第一次接触项目 | 本文 → [overview.md](overview.md) → [modules/kernel.md](modules/kernel.md) |
| 跑起来看看 | [operations.md](operations.md) → 根目录 README |
| 修改内核 / 调度 / 事件 | [modules/kernel.md](modules/kernel.md) → [plugin-api-reference.md](plugin-api-reference.md) → [testing.md](testing.md) |
| 接入真实模型 / 工具 / 存储 | [plugin-development.md](plugin-development.md) → [plugin-api-reference.md](plugin-api-reference.md) |
| 改宿主、配置、CLI | [modules/host.md](modules/host.md) → [modules/cli.md](modules/cli.md) |
| 改协议 / 客户端 / 传输 | [modules/protocol.md](modules/protocol.md) → [modules/host.md](modules/host.md) |
| 改桌面薄壳 / 宿主监管 / 打包 | [modules/desktop.md](modules/desktop.md) → [modules/protocol.md](modules/protocol.md) → [security.md](security.md) → [signing.md](signing.md) → [release.md](release.md) |
| 改 UI host / workbench / 渲染器 | [ui-host.md](ui-host.md) → [modules/desktop.md](modules/desktop.md) → [architecture.md §5.9](../architecture.md#59-客户端-ui-插件平面phase-1仅内置-workbench) |
| 做跨平台能力 | [modules/platform.md](modules/platform.md) → [testing.md](testing.md) 的双平台小节 |
| 排查运行问题 | [operations.md](operations.md) |

---

## 2. 文档地图

| 文件 | 内容 | 对应源码 |
| --- | --- | --- |
| [overview.md](overview.md) | 系统模型、四层概念、依赖方向、事件/钩子/插件总览、不变量 | 全局 |
| [modules/kernel.md](modules/kernel.md) | `@once/kernel` 源文件地图、turn 时序、调度、会话重放、注册表、钩子总线、在途操作、预算与门禁 | `packages/kernel` |
| [modules/host.md](modules/host.md) | `@once/host`：配置分层/信任边界、manifest 装载、生命周期与 drain、store 落盘与 resume、失败隔离 | `packages/host` |
| [modules/protocol.md](modules/protocol.md) | `@once/protocol`：JSON-RPC 信封、initialize/admin、插件管理方法、通知与错误码 | `packages/protocol` |
| [modules/platform.md](modules/platform.md) | `@once/platform`：shell 探测、killTree、路径、EOL、UTF-8 与平台硬规则 | `packages/platform` |
| [modules/cli.md](modules/cli.md) | `@once/cli` 命令、审批、渲染、退出码、冒烟 | `apps/cli` |
| [modules/desktop.md](modules/desktop.md) | `@once/desktop`：Electron main、utilityProcess 宿主监管、内部 IPC、`app://once`、对话客户端、渲染层安全与崩溃恢复 | `apps/desktop` |
| [ui-host.md](ui-host.md) | 桌面 UI shell 与内置 workbench：`UiHost`/`UiActions`、模板归属、渲染器注册表、Phase 1 信任边界 | `apps/desktop/src/client/ui`、`apps/desktop/renderer`、`packages/ui-sdk`、`plugins/ui-default` |
| [modules/ui-sdk.md](modules/ui-sdk.md) | `@once/ui-sdk`：浏览器侧 UI 契约、只读视图模型、动作接口与渲染器接口（类型-only） | `packages/ui-sdk` |
| [modules/ui-default.md](modules/ui-default.md) | `@once/plugin-ui-default`：默认 workbench 的模板、样式、渲染器与生命周期 | `plugins/ui-default` |
| [modules/store-jsonl.md](modules/store-jsonl.md) | JSONL 会话存储：布局、单写者锁、stale 接管、崩溃容忍、恢复接入 | `plugins/store-jsonl` |
| [modules/tools-fs.md](modules/tools-fs.md) | 文件工具：read/write/edit/glob/grep、路径防护、EOL/BOM、diff preview | `plugins/tools-fs` |
| [modules/tools-shell.md](modules/tools-shell.md) | Shell 工具：探测、UTF-8、退出码、超时与进程树终止 | `plugins/tools-shell` |
| [modules/policy-default.md](modules/policy-default.md) | 默认策略：ask/allow/deny、高危拒绝、按会话授权 | `plugins/policy-default` |
| [modules/prompt-default.md](modules/prompt-default.md) | 默认提示词：系统段、工作目录、平台、可移除性 | `plugins/prompt-default` |
| [modules/provider-anthropic.md](modules/provider-anthropic.md) | Anthropic Provider：SSE、工具/推理增量、usage、错误与 abort | `plugins/provider-anthropic` |
| [modules/provider-openai.md](modules/provider-openai.md) | OpenAI 兼容 Provider：SSE chunk、工具调用、本地网关 | `plugins/provider-openai` |
| [modules/context-budget.md](modules/context-budget.md) | 上下文预算：估算、裁剪点、摘要视图、按 seq 缓存 | `plugins/context-budget` |
| [modules/mcp-bridge.md](modules/mcp-bridge.md) | MCP Bridge：stdio JSON-RPC、工具发现/调用、注解映射、子进程清理 | `plugins/mcp-bridge` |
| [modules/audit-export.md](modules/audit-export.md) | 审计导出：本地 JSONL、redacted/metadata 模式、字段与形态脱敏、默认关闭 | `plugins/audit-export` |
| [modules/sidecar.md](modules/sidecar.md) | 进程隔离：NDJSON 协议、能力 API、工具/Provider/命令/钩子/事件代理、崩溃与关闭 | `plugins/sidecar` |
| [plugin-development.md](plugin-development.md) | 插件开发手册：形态、工具、Provider、钩子、命令、存储、测试、打包、信任模型 | `packages/plugin-sdk`、`plugins/*`（M1 起） |
| [plugin-api-reference.md](plugin-api-reference.md) | 契约速查：Harness、PluginContext、钩子、事件、Tool/Provider/Command/SessionStore、限制与错误码 | `packages/kernel` 导出 |
| [testing.md](testing.md) | `verify` 流水线、测试替身、静态门禁、双平台验证、验收映射 | `*/test`、`scripts/` |
| [operations.md](operations.md) | 运行演示、桌面薄壳、审批交互、退出码、常见故障与排查 | `apps/cli`、`apps/desktop`、`packages/host` |
| [security.md](security.md) | X-05 安全清单：信任边界、admin、审批、网络/凭据、渲染层与残留风险 | 全局 |
| [signing.md](signing.md) | M3-04 签名/公证：证书 secrets、签名工作流、验证脚本与 unsigned 降级 | `apps/desktop/electron-builder.yml`、`.github/workflows/release-sign.yml` |
| [release.md](release.md) | M3-06 发布流水线：tag 触发、版本注入、安装冒烟、checksum、release notes 与 draft release | `.github/workflows/release.yml`、`scripts/release-notes.mjs`、`scripts/checksums.mjs` |

包名与文档覆盖（`npm run check` 会强制校验）：

- `@once/kernel` → [modules/kernel.md](modules/kernel.md)、[plugin-api-reference.md](plugin-api-reference.md)
- `@once/plugin-sdk` → [plugin-development.md](plugin-development.md)
- `@once/ui-sdk` → [ui-host.md](ui-host.md)、[modules/ui-sdk.md](modules/ui-sdk.md)
- `@once/plugin-ui-default` → [ui-host.md](ui-host.md)、[modules/ui-default.md](modules/ui-default.md)
- `@once/host` → [modules/host.md](modules/host.md)
- `@once/protocol` → [modules/protocol.md](modules/protocol.md)
- `@once/platform` → [modules/platform.md](modules/platform.md)
- `@once/cli` → [modules/cli.md](modules/cli.md)
- `@once/desktop` → [modules/desktop.md](modules/desktop.md)
- `@once/plugin-store-jsonl` → [modules/store-jsonl.md](modules/store-jsonl.md)
- `@once/plugin-tools-fs` → [modules/tools-fs.md](modules/tools-fs.md)
- `@once/plugin-tools-shell` → [modules/tools-shell.md](modules/tools-shell.md)
- `@once/plugin-policy-default` → [modules/policy-default.md](modules/policy-default.md)
- `@once/plugin-prompt-default` → [modules/prompt-default.md](modules/prompt-default.md)
- `@once/plugin-provider-anthropic` → [modules/provider-anthropic.md](modules/provider-anthropic.md)
- `@once/plugin-provider-openai` → [modules/provider-openai.md](modules/provider-openai.md)
- `@once/plugin-context-budget` → [modules/context-budget.md](modules/context-budget.md)
- `@once/plugin-mcp-bridge` → [modules/mcp-bridge.md](modules/mcp-bridge.md)
- `@once/plugin-audit-export` → [modules/audit-export.md](modules/audit-export.md)
- `@once/plugin-sidecar` → [modules/sidecar.md](modules/sidecar.md)

---

## 3. 同步规则（强制）

任何 harness 变更都必须同时更新本知识库与 [progress.md](../progress.md)，并在同一次提交里完成。顺序固定：

1. **契约变更**（事件、钩子、插件 API、协议、Schema 子集、限制默认值）先改 [architecture.md](../architecture.md)。
2. 再改代码与测试。
3. 再更新知识库对应页面。
4. 最后更新 [progress.md](../progress.md)，写入状态、验证命令与偏差。

契约变更若只改代码不改 architecture.md，视为架构退化；双向不一致时以 architecture.md 为准并立即修复。

### 变更影响矩阵

| 改动位置 | 必须同步 |
| --- | --- |
| `packages/kernel/src/*` 的公开类型/函数 | architecture.md（若改契约）→ `knowledge/plugin-api-reference.md` → `knowledge/modules/kernel.md` → progress.md |
| 钩子列表、事件类型、字段、durable 语义 | architecture.md §4.6 / §4.7 → 两个 API 文档 → progress.md |
| 调度顺序、审批/超时/截断、错误码 | architecture.md §4.5 / §10 → `modules/kernel.md` → `plugin-api-reference.md` → progress.md |
| 插件生命周期、SDK 导出、definePlugin | architecture.md §5 → `plugin-development.md` → progress.md |
| 协议方法、错误码、admin/initialize | architecture.md §6 / §11 → `modules/protocol.md` → progress.md |
| 宿主装载流程、配置优先级、失败隔离 | architecture.md §5.6 / §6.3 → `modules/host.md` → progress.md |
| CLI 命令、审批交互、退出码 | architecture.md §6.3 → `modules/cli.md` → `operations.md` → progress.md |
| 桌面 main / 宿主监管 / 对话客户端 / 渲染层安全 | architecture.md §6.3 → `modules/desktop.md` → `security.md` → progress.md |
| UI host / 内置 workbench / 渲染器注册表 | architecture.md §5.9 → `ui-host.md` → `modules/ui-sdk.md` / `modules/ui-default.md` → `modules/desktop.md` → `security.md` → progress.md |
| 打包、签名、公证、发布凭据 | architecture.md §6.3 → `modules/desktop.md` → `signing.md` → progress.md |
| 发布流水线、版本注入、checksum、draft release | `release.md` → `scripts/release-notes.mjs`、`scripts/checksums.mjs` → progress.md |
| 平台能力与跨平台行为 | architecture.md §8 → `modules/platform.md` → `testing.md` → progress.md |
| 审计导出、事件脱敏、遥测开关 | `modules/audit-export.md` → `security.md` → progress.md |
| 进程隔离、sidecar 协议、能力 API | architecture §5.5 / D-16 → `modules/sidecar.md` → `security.md` → progress.md |
| 脚本、CI、门禁 | `testing.md` → progress.md |
| 新增 package / plugin / app | 本文档地图 → 对应模块文档 → progress.md（`npm run check` 会拦截遗漏） |

### 门禁

- `node scripts/check-knowledge.mjs`：检查 `docs/architecture.md`、`docs/progress.md`、本文档存在，并要求每个 workspace 包名至少出现在知识库中。
- `node scripts/check-kernel.mjs`：检查内核零 IO、零依赖、LOC 预算与 `process.platform` 收敛。
- 两者都在 `npm run verify` 中执行。

---

## 4. 写作约定

- 描述**当前实现**时用「已实现」，描述未来能力时显式标 **M1/M2/M3 计划**。
- 涉及契约的表格必须与 architecture.md 一致；发现冲突先修文档再改代码。
- 代码示例优先使用真实导出名与真实类型，避免伪代码。
- 新增模块文档时同步更新上面的地图与影响矩阵。
- 不把进度流水写进本目录；流水归 [progress.md](../progress.md)，本目录只保留“长期有效”的知识。
