# 模块：扩展机制（Hooks / MCP）

路径：
- `packages/core/src/hooks.ts` —— 钩子契约
- `packages/runtime/src/mcp/` —— MCP 客户端与工具桥接

定位：让第三方在不修改内核的前提下改变行为或接入新能力。

---

## 1. Hooks

### 1.1 契约

四个可选钩子，同步或异步均可：

| 钩子 | 时机 | 能做什么 |
|---|---|---|
| `onUserPromptSubmit` | 用户提交后、进入模型前 | 改写提示词（注入项目规范、附加约束） |
| `onToolBefore` | 工具执行前、**权限判定前** | 修改参数、直接拒绝 |
| `onToolAfter` | 工具执行后 | 改写结果（脱敏、裁剪、补充说明） |
| `onTurnEnd` | 一轮结束（含失败与中断） | 通知、统计、清理 |

### 1.2 为什么 `onToolBefore` 必须在 policy 之前

钩子可能修改参数。若先判定权限再修改，用户批准的是**旧参数**，实际执行的却是**新参数**——
这是典型的安全漏洞（批准 `rm temp.txt`，实际执行 `rm -rf /`）。

顺序固定为：`校验 → 钩子 → 权限判定 → 执行 → 钩子`。

### 1.3 异常隔离

所有钩子调用都包在 try/catch 里，失败即降级为「无钩子」行为：

- 扩展代码由第三方编写，其缺陷不应摧毁用户的整轮任务。
- 代价：钩子静默失败时行为与预期不符，排查困难。

**因此钩子实现方必须自行打印日志**，不要依赖内核报错。这是刻意的取舍：可用性优先于可观测性。

### 1.4 与 Policy 的区别

| | Policy | Hooks |
|---|---|---|
| 回答 | 「是否允许」 | 「如何变换」 |
| 返回 | allow / ask / deny | 继续 / 改参数 / 拒绝 / 改写结果 |
| 失败后果 | 抛错则整轮失败 | 抛错则降级 |

两者都挂在工具边界上，但职责不同。需要「按规则禁止某类操作」用 Policy；需要「按规则改写」用 Hooks。

---

## 2. MCP 客户端

### 2.1 为什么自实现

内核只需要两个方法：`tools/list` 与 `tools/call`。协议是换行分隔的 JSON-RPC 2.0。
引入官方 SDK 会带来依赖与版本耦合，自实现约 200 行。

**只支持 stdio 传输**：SSE/HTTP 传输在多用户托管场景才有意义，本地 harness 拉起子进程是主流形态。

### 2.2 与内置工具同构

`createMcpTools` 产出的 `Tool` 与内置工具结构完全一致，注册进同一个 `ToolRegistry`，
走同一条 `DefaultToolExecutor` 路径。**不为外部工具开特例**——这是「能力单一出口」不变量的体现。

固定策略：
- `concurrency: 'exclusive'`：外部工具的影响范围不可知，一律串行。
- `risk: 'ask'`：一律需要审批。

宁可多一次确认，也不要让未知工具静默执行。

### 2.3 schema 收敛的取舍

MCP 返回的是完整 JSON Schema，内核只支持子集（`type` / `properties` / `required`）。

| 处理 | 结果 |
|---|---|
| 支持的类型 | 原样保留 |
| 不支持的类型（如 `null`） | 降级为 `string`，不丢字段 |
| `enum`、`oneOf`、`patternProperties` | **丢弃** |
| 非字符串的 `required` 项 | 过滤掉 |

**风险**：参数校验变宽松，模型可能传更离谱的参数。
**取舍理由**：拒绝未知 schema 会导致大量 MCP 工具无法接入；放宽校验的代价是工具自身仍会报错，用户能看到原因。

---

## 3. 坑位清单

| 坑 | 触发条件 | 后果 | 规避 |
|---|---|---|---|
| 子进程残留 | 客户端未 `close()` | MCP 服务进程在 harness 退出后仍存活 | 必须在 `finally` 中关闭 |
| 请求永久挂起 | 服务端不响应某个请求 | 工具调用卡死 | 每个请求带 30s 超时 |
| 非 JSON 输出干扰 | 服务端向 stdout 打印日志 | 解析失败 | 解析异常时跳过该行，不中断连接 |
| JSON-RPC id 冲突 | 多请求并发时 id 复用 | 响应错配 | `nextId` 单调递增，不回收 |
| 工具名冲突 | MCP 工具与内置工具同名 | `ToolRegistry.register` 抛错 | 已知限制：需要用户改名或换服务 |
| 钩子静默失败 | 扩展代码抛错 | 行为与预期不符且无报错 | 钩子实现方必须自行打日志 |

---

## 4. 接入方式

### 4.1 使用 MCP 工具

```bash
npm run cli -- --cwd . --task "..." --yes \
  --mcp "node packages/runtime/test/fixtures/mcp-server.mjs"
```

启动时会打印：

```
MCP: node 提供 1 个工具
工具: read_file, write_file, edit_file, glob, grep, bash, echo
```

外部工具与内置工具在同一个列表里，模型无法区分也不需要区分。

### 4.2 使用钩子

```ts
const deps: TurnDeps = {
  // ...
  hooks: {
    onUserPromptSubmit: (prompt) => `${prompt}\n\n项目规范：所有修改必须附带测试。`,
    onToolBefore: (call) =>
      call.name === 'bash' && String((call.input as { command?: string }).command).includes('rm -rf')
        ? { action: 'deny', reason: '禁止递归删除' }
        : { action: 'continue' },
    onToolAfter: (_call, result) => ({ ...result, content: redact(result.content) }),
    onTurnEnd: (summary) => console.log(`本轮结束：${summary.stopReason}，${summary.steps} 步`),
  },
};
```

---

## 5. 测试

| 文件 | 覆盖 |
|---|---|
| `packages/core/test/loop.test.ts` | 提示词改写、`onTurnEnd` 汇总、钩子抛错降级 |
| `packages/runtime/test/executor.test.ts` | `onToolBefore` 拒绝/改参/改参非法、`onToolAfter` 改写、异常降级 |
| `packages/runtime/test/mcp.test.ts` | 握手、列出工具、调用工具、工具桥接、schema 收敛 |

MCP 测试用 `test/fixtures/mcp-server.mjs` 作为真实子进程——只 mock 网络协议层，不 mock 进程模型，
这样能覆盖到「子进程通信、换行分帧、id 匹配」这些真实代码路径。

---

## 6. 未完成

| 项 | 说明 |
|---|---|
| MCP 资源（resources）与提示词（prompts） | 只实现了 tools |
| MCP 通知处理 | 服务端主动通知被忽略 |
| 工具名冲突处理 | 当前直接抛错，未提供自动前缀 |
| 钩子的执行顺序 | 只支持单个 Hooks 对象，不支持链式注册多个扩展 |
