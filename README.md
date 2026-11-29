# once-harness

内核极小的可插拔编码 Agent。内核只负责循环、调度、事件与插件机制；模型、工具、权限、提示词、存储都是插件。

**当前状态：M4 已完成（M4-02 暂缓）** — M0–M3 阶段门均已关闭（M2 tag `v0.2.0`；`v0.3.0` draft 是 M3 构建，待人工发布）。M3 已交付 CLI / 桌面客户端、utilityProcess 宿主监管与崩溃恢复、dmg/NSIS 打包、安装冒烟、发布流水线与用户文档。

M4 已合并：**钥匙串**（`${keychain:NAME}` + `once keychain set/get/delete`）、**进程隔离**（`@once/plugin-sidecar`，子进程 + 能力 API，内核契约不变）、**模型摘要**（`context-budget` 可选 `summarizer: "model"`）、**审计导出**（本地 JSONL，默认关闭）、**边界加固**（遍历/长路径/编码/输出上限）。

按 architecture D-17 **不采购代码签名证书**：发布为 unsigned 降级构建并明确标注；M3-04 真实签名/公证与 M4-02 自动更新暂缓，不作为阻塞项。插件 API 与协议保持冻结，只增不改。

## 快速开始

```bash
npm install
npm run verify                       # typecheck + 门禁 + 292 个测试 + CLI / Electron 冒烟

node apps/cli/dist/main.js run "hello" --yes
node apps/cli/dist/main.js chat --yes
npx electron apps/desktop            # 桌面对话客户端
npm run package:desktop:mac          # 生成 dmg（Windows 用 package:desktop:win）
npm run smoke:installer              # 安装/挂载后跑完整冒烟
# 推荐把 API key 放进系统钥匙串（配置写 "${keychain:ANTHROPIC_API_KEY}"）
node apps/cli/dist/main.js keychain set ANTHROPIC_API_KEY
# 真实模型验收（可选；需要对应环境变量）：
ANTHROPIC_API_KEY=... npm run smoke:real
DEEPSEEK_API_KEY=... npm run smoke:real -- --provider deepseek
```

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | 架构基线、契约、不变量、决策（契约唯一来源） |
| [docs/roadmap.md](docs/roadmap.md) | M0–M4 任务拆分与阶段门 |
| [docs/progress.md](docs/progress.md) | 当前进度、验证证据、偏差与下一步 |
| [docs/user-guide.md](docs/user-guide.md) | 用户指南：安装、配置真实模型、插件、数据与排障 |
| [docs/knowledge/](docs/knowledge/README.md) | 知识库：维护、扩展、插件开发 |

## 仓库结构

```text
packages/kernel       纯内核：循环、调度、事件、注册表（零 IO、零运行时依赖）
packages/plugin-sdk   插件作者唯一依赖：契约 + definePlugin
packages/host         配置分层/信任边界、manifest 装载、store 落盘与 resume
packages/protocol     JSON-RPC 2.0、WS 守护进程、会话订阅与审批路由
packages/platform     平台差异收敛层
plugins/store-jsonl   JSONL 会话存储
plugins/tools-fs      文件工具（read/write/edit/glob/grep）
plugins/tools-shell   Shell 工具
plugins/policy-default 默认策略
plugins/prompt-default 默认提示词
plugins/provider-anthropic Anthropic Provider
plugins/provider-openai  OpenAI 兼容 Provider
plugins/context-budget   上下文预算与可选模型摘要
plugins/mcp-bridge       MCP Bridge（stdio JSON-RPC）
plugins/audit-export     本地审计导出（默认关闭）
plugins/sidecar          进程隔离桥（子进程 + 能力 API）
apps/cli              once chat / once run
apps/desktop          Electron 薄壳 + 对话客户端：utilityProcess 宿主监管、沙箱渲染层
scripts               测试收集、静态门禁、知识库门禁、CLI / Electron 冒烟
```

## 贡献约定

- 契约变更先改 `docs/architecture.md`，再改代码。
- 每次 harness 变动同步更新 `docs/knowledge/` 与 `docs/progress.md`；`npm run check` 会校验模块覆盖。
- 平台改动必须在 macOS 与 Windows 各验证一次。

## 许可

[MIT](LICENSE) © oncechen
