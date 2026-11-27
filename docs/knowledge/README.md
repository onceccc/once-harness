# once-harness 知识库

> 代码回答「是什么」，这里回答「为什么这样做」以及「改这里会牵连什么」。

本目录是项目的长期记忆。需求与范围见 [`../requirements.md`](../requirements.md)，本目录只记录**设计意图、约束与演进方式**。

---

## 1. 文档索引

| 文档 | 回答的问题 | 何时必须更新 |
|---|---|---|
| [`../progress.md`](../progress.md) | 现在做到哪一步、哪些有证据、哪些没做 | **每次完成里程碑、引入依赖、或改变完成度时** |
| [`architecture.md`](./architecture.md) | 系统分成几层、数据怎么流动、有哪些不可违背的约束 | 分层调整、新增跨层接口、新增扩展点 |
| [`modules/core.md`](./modules/core.md) | 内核每个文件负责什么、有哪些隐含假设 | 修改 `packages/core` 下任何公共接口 |
| [`modules/platform.md`](./modules/platform.md) | 跨平台差异如何处理、踩过哪些坑 | 修改 `packages/platform`，或发现新的平台差异 |
| [`modules/runtime.md`](./modules/runtime.md) | 工具如何被执行、权限如何判定、状态如何落盘 | 修改执行器、策略、存储 |
| [`modules/tools-builtin.md`](./modules/tools-builtin.md) | 每个内置工具的风险等级与行为边界 | 新增工具、调整风险等级或并发语义 |
| [`modules/providers.md`](./modules/providers.md) | 模型协议如何翻译、厂商差异坑在哪 | 新增 Provider、调整消息翻译 |
| [`modules/desktop.md`](./modules/desktop.md) | 界面如何与内核对接、HTTP/SSE 契约、审批机制 | 修改 `apps/desktop`、新增界面能力 |
| [`modules/extensions.md`](./modules/extensions.md) | 钩子如何插入执行链、MCP 工具如何接入 | 新增钩子、修改 MCP 客户端 |
| [`decisions.md`](./decisions.md) | 为什么选了 A 而不是 B，什么条件下应重新评估 | 做出任何技术选型或推翻既有决策 |

---

## 2. 维护规范

### 2.1 必须更新知识库的触发条件

满足任意一条，就必须在同一个变更里更新知识库：

1. 修改 `packages/*/src/index.ts` 导出内容（即公共接口变化）。
2. 新增或删除工具、事件类型、Provider。
3. 修复涉及跨平台差异的缺陷（需要补进 `platform.md` 的坑位清单）。
4. 引入或移除运行时依赖。
5. 推翻 `decisions.md` 中的既有 ADR。
6. **里程碑状态发生变化**（完成、回退、部分达成）—— 必须同步 `../progress.md`。

仅修改内部实现、不改变行为契约时，不需要更新。

> `progress.md` 是唯一进度来源。**不要在对话或口头汇报中声明「已完成」，除非它已在 `progress.md` 中登记且带有证据。**

### 2.2 更新流程

```
读 architecture.md 的不变量
  -> 改代码
  -> 更新对应 modules/*.md 的职责表与坑位
  -> 若涉及取舍，追加一条 ADR 并在 decisions.md 索引登记
  -> 若影响到需求范围，回头改 requirements.md
```

### 2.3 写作要求

- **写因果，不写清单**。不要写「core 有 10 个文件」，要写「为什么这些文件必须零 IO」。
- **坑位必须带触发条件**。不要写「注意 Windows」，要写「Windows 下 spawn 未加 `detached` 时，killTree 会误杀父进程组」。
- **结论要可验证**。涉及行为的断言应能对应到具体文件与函数。

---

## 3. 快速上手

```bash
npm install              # 安装 typescript 与 tsx
npm run demo             # 内置演示：临时工作区 + 自动批准，无需 API 凭据
npm run verify           # 类型检查 + 全部测试

# 接入真实模型（二选一）
OPENAI_API_KEY=sk-...    npm run cli -- --provider openai --model gpt-4o-mini \
  --cwd ./some-repo --task "修复 lint 错误" --yes
ANTHROPIC_API_KEY=sk-... npm run cli -- --provider anthropic --model claude-sonnet-4-5 \
  --cwd ./some-repo --task "修复 lint 错误" --yes

# 恢复会话
npm run cli -- --resume <sessionId> --task "继续刚才的任务" --yes

# 桌面界面（浏览器打开 http://127.0.0.1:4317）
npx tsx apps/desktop/src/server.ts --cwd . --port 4317

# Electron 外壳（未验证）
npm run electron --workspace @once-harness/desktop
```

演示闭环：`read_file` -> `edit_file` -> `bash node check.mjs` -> 结束。
Mock 模式无需任何凭据，因此 CI 与本地调试都能跑。

---

## 4. 当前状态

| 项 | 状态 |
|---|---|
| 对应里程碑 | M1 + M2 部分（执行器并发、权限、超时、会话恢复已完成） |
| 真实模型接入 | 已实现 OpenAI 兼容与 Anthropic 两个适配器；**尚未用真实凭据验证** |
| 界面 | 三栏界面可用（文件树 / Monaco / 对话 / 审批 / Diff / 中断 / 诊断回流）；Electron 窗口 macOS 已验证 |
| 上下文压缩 | 已实现提取式摘要（可替换为模型摘要），见 `modules/core.md` 2.3 |
| 扩展机制 | Hooks（提示词/工具/轮次）与 MCP 工具接入已完成 |
| 会话恢复 | 已实现（`--resume <sessionId>`） |

### 4.1 已验证

| 项 | 证据 | 平台 |
|---|---|---|
| 端到端闭环（读 -> 改 -> 执行验证） | `npm run demo` 输出 `stop=end_turn`，检查脚本通过 | macOS 已实测 |
| 内核逻辑（消息序列、坏参数回灌、步数上限、中断、压缩事件） | 5 个用例通过 | 平台无关（纯内存） |
| 执行器逻辑（自动放行、拒绝、并发、串行、超时、中断、截断） | 10 个用例通过 | 平台无关（纯内存） |
| 类型完整性 | `npm run typecheck` 无错误 | 平台无关 |
| 事件与检查点落盘 | `.once-harness/agents/main/sessions/*/events.jsonl` | macOS 已实测 |
| 会话恢复 | `--resume` 沿用原 sessionId，事件追加同一日志 | macOS 已实测 |
| Electron 窗口 | v45.5.0 启动成功，5 个进程，后端端口 200 | macOS 已实测 |
| 界面中断（含打断审批） | `stopReason=aborted`，审批卡片被清理 | macOS 已实测 |
| Provider 协议翻译（请求体结构、SSE 解析、工具参数拼接、`tool_result` 位置、错误体透传） | 本地假服务器验证，17 个用例通过 | 平台无关 |
| Provider 真实请求 | **无证据**：本机无 API Key，未发出过真实调用 | 未验证 |

### 4.2 未验证（需在 Windows 上确认）

以下路径只有 macOS 实测记录，Windows 依赖 CI（`.github/workflows/ci.yml`）覆盖：

- `detectShell` 的 `pwsh` 回退链。
- `killTree` 的 `taskkill /T /F` 分支。
- `bash` 工具在 PowerShell 下的参数转义。
- 临时目录路径拼接与 CRLF 保留。

**在 Windows 上首次跑通前，不应声称 M1 已满足「双端通过」的验收标准。**

---

## 5. 阅读顺序建议

1. 先看 [`../requirements.md`](../requirements.md) 的 1-2 章，明确范围。
2. 再看 [`architecture.md`](./architecture.md)，建立分层心智模型。
3. 动手前读 [`modules/core.md`](./modules/core.md)，它是所有其它模块的依赖方向基准。
4. 遇到平台问题时查 [`modules/platform.md`](./modules/platform.md) 的坑位清单。
