# once-harness

内核极小的可插拔编码 Agent。内核只负责循环、调度、事件与插件机制；模型、工具、权限、提示词、存储都是插件。

> 项目阶段、验证证据与已知限制以 [docs/progress.md](docs/progress.md) 为准，规划见 [docs/roadmap.md](docs/roadmap.md)。当前发布为 **unsigned** 构建（不采购签名证书，自动更新暂缓），详见 [signing.md](docs/knowledge/signing.md)。

## 快速开始

```bash
npm install
npm run verify                       # typecheck + 门禁 + 全部测试 + CLI / Electron 冒烟

node apps/cli/dist/main.js run "hello" --yes
node apps/cli/dist/main.js chat --yes
npx electron apps/desktop            # 桌面对话客户端
npm run package:desktop:mac          # 生成 dmg（Windows 用 package:desktop:win）
npm run smoke:installer              # 安装/挂载后跑完整冒烟
# 桌面首次启动会弹出 API Key 引导；也可手动把 key 放进系统钥匙串
# （配置写 "${keychain:ANTHROPIC_API_KEY}"）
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
