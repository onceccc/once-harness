# once-harness

内核极小的可插拔编码 Agent。内核只负责循环、调度、事件与插件机制；模型、工具、权限、提示词、存储都是插件。

**当前状态：M3（桌面与分发）进行中** — M0、M1、M2 阶段门均已关闭（M2 tag `v0.2.0`），插件 API 与协议已冻结。CLI 支持配置、默认发行版、会话恢复、真实 Provider、`serve`/`attach` 与 `plugin` 管理。M3-01 已通过双平台 CI：main 通过 `utilityProcess` 拉起宿主，宿主崩溃自动重启。M3-02 已实现并通过双平台 CI：桌面对话客户端支持会话列表、流式消息、工具卡、审批 diff、插件状态与断线快照恢复，渲染层沙箱且只走本机 WebSocket。M3-03 已通过双平台 CI：工作区依赖物化 staging、asar/unpack、dmg 与 NSIS，CI 会安装并启动产物跑完整冒烟。M3-04 签名/公证流水线与验证脚本已实现；真实签名等待证书 secrets，当前 CI 产物明确标记为 unsigned。M3-05 桌面端到端已通过双平台 CI：开发态与安装包共用同一流程，覆盖多会话、审批允许/拒绝、宿主崩溃重启与会话恢复。M3-06 发布流水线已实现并用 tag `v0.3.0` 验证到打包/安装冒烟/artifacts：draft release 因私有仓库 Actions 额度由同一 run 产物按文档回退生成，包含 dmg、NSIS setup 与 `SHA256SUMS.txt`。M3-07 用户文档已补齐：安装、真实模型配置、插件管理、数据与排障。**M3 阶段门条件已满足**；真实签名（M3-04）与自动 release job（M3-06）待证书与 Actions 额度恢复后补跑。

## 快速开始

```bash
npm install
npm run verify                       # typecheck + 门禁 + 254 个测试 + CLI / Electron 冒烟

node apps/cli/dist/main.js run "hello" --yes
node apps/cli/dist/main.js chat --yes
npx electron apps/desktop            # 桌面对话客户端
npm run package:desktop:mac          # 生成 dmg（Windows 用 package:desktop:win）
npm run smoke:installer              # 安装/挂载后跑完整冒烟
# 真实模型验收（可选，需要 API key）：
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
plugins/context-budget   上下文预算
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
