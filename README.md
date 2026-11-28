# once-harness

内核极小的可插拔编码 Agent。内核只负责循环、调度、事件与插件机制；模型、工具、权限、提示词、存储都是插件。

**当前状态：M2（运行时插件系统）进行中** — M0、M1 阶段门均已关闭：真实 DeepSeek 模型闭环与双平台 CI 通过。M2-01~M2-04 已实现插件生命周期、drain、热启停/reload、JSON-RPC 插件管理与 WS 守护进程/attach（M2-01..03 已通过双平台 CI）。CLI 支持配置、默认发行版、会话恢复、真实 Provider 与 `serve`/`attach`；会话订阅、MCP 与桌面端尚未实现。

## 快速开始

```bash
npm install
npm run verify                       # typecheck + 门禁 + 192 个测试 + CLI 冒烟

node apps/cli/dist/main.js run "hello" --yes
node apps/cli/dist/main.js chat --yes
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
| [docs/knowledge/](docs/knowledge/README.md) | 知识库：维护、扩展、插件开发 |

## 仓库结构

```text
packages/kernel       纯内核：循环、调度、事件、注册表（零 IO、零运行时依赖）
packages/plugin-sdk   插件作者唯一依赖：契约 + definePlugin
packages/host         配置分层/信任边界、manifest 装载、store 落盘与 resume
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
scripts               测试收集、静态门禁、知识库门禁、冒烟
```

## 贡献约定

- 契约变更先改 `docs/architecture.md`，再改代码。
- 每次 harness 变动同步更新 `docs/knowledge/` 与 `docs/progress.md`；`npm run check` 会校验模块覆盖。
- 平台改动必须在 macOS 与 Windows 各验证一次。
