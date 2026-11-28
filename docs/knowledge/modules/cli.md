# CLI 模块（`@once/cli`）

CLI 是 M0 的协议客户端与宿主入口：创建宿主、提交输入、渲染事件、响应审批。它不包含业务逻辑；权限、工具、模型全部来自插件。

- 源码：`apps/cli/src`
- 入口：`dist/main.js`（`once` bin）
- 预算：≤ 800 行，只使用 `node:*` 与 workspace 包
- 当前命令面：`chat` / `run`；M2 加入 `serve` / `attach` / `plugin` / `session`

---

## 1. 命令与参数

```text
once chat [--yes] [--model <id>] [--cwd <path>]
once run "<task>" [--yes] [--model <id>] [--cwd <path>]
once --help | -h
once --version | -v
```

| 选项 | 作用 |
| --- | --- |
| `--yes` / `-y` | 非交互：把演示策略切到 `allow`。**不是内核旁路**，仍会产生 `tool.decided` |
| `--model <id>` | 覆盖模型，格式 `<providerId>/<modelId>`；默认 `mock/scripted` |
| `--cwd <path>` | 会话工作目录；默认当前目录 |
| `--model=value` / `--cwd=value` | 等号形式等价 |

`run` 的多个位置参数会合并为任务文本；`chat` 不接受额外位置参数。

---

## 2. 运行流程

```text
parseArgs
  └─ createHost({ config, plugins: createMemoryDistribution(), approve, onEvent })
       └─ createSession()
            ├─ run: 执行一次 turn，按 reason 设置退出码
            └─ chat: readline 循环，每行提交一次 turn，exit/quit 退出
```

- `SIGINT`：有活跃 turn → `session.cancel()`；空闲 → 关闭宿主并以 130 退出。
- `--yes` 同时把 `pluginsConfig['@once/plugin-demo-policy'].mode` 设为 `allow`，保证配置优先级可见。
- 退出码：

| 码 | 含义 |
| ---: | --- |
| 0 | turn 以 `stop` 结束 |
| 1 | turn 以 `error` 结束，或启动异常 |
| 2 | 参数错误（打印帮助） |
| 130 | 用户取消（aborted 或 SIGINT） |

---

## 3. 审批交互

由 `approval.ts` 实现，只在 `interactive`（默认 stdin 是 TTY）时询问；非交互且没有 `--yes` 时直接拒绝。

```text
⚠ 审批请求: 修改 demo.txt
  写入 12 字符
  --- a/demo.txt
  +++ b/demo.txt
  +hello
  风险: medium
允许执行？[y] 本次 / [s] 本会话 / [N] 拒绝:
```

- `y` → `{ allowed: true, scope: 'once' }`
- `s` → `{ allowed: true, scope: 'session' }`，策略插件收到 `approval.resolved` 后记住该工具
- 其它 → 拒绝，模型收到 `[permission_denied] 用户拒绝`
- 审批输入被关闭/异常 → 拒绝，不挂住循环

审批展示只读取 `ToolSpec` / `ToolPreview`；不要在这里做策略判断。

---

## 4. 渲染器

`renderer.ts` 只消费事件：

| 事件 | 输出 |
| --- | --- |
| `text.delta` | 原样流式输出 |
| `tool_call.start` | `⚙ <tool>` |
| `tool.completed` | `✓/✗ <tool>: <单行摘要>`，默认截断 400 字符 |
| `message.committed` | 若流式 delta 已输出则不重复；否则补打文本 |
| `turn.finished` | 换行；error 打印错误；aborted / max_steps 打印原因 |
| `reasoning.delta` | 忽略（M1 可做折叠展示） |
| 其它 | 忽略 |

所有输出走 stdout；宿主日志走 stderr，避免污染。

---

## 5. 演示行为

默认使用 `createMemoryDistribution()` 与 `mock/scripted`：

```bash
npm run build
node apps/cli/dist/main.js run "hello" --yes
#  ⚙ echo
#    ✓ echo: hello
#  已完成工具调用。结果：hello

node apps/cli/dist/main.js run "write: demo content" --yes
#  ⚙ demo_write
#    ✓ demo_write: 已模拟写入 demo.txt：demo content（演示工具不落盘）
```

不加 `--yes` 时，`write:` 会触发终端审批；`hello` 走 echo（只读）不询问。

---

## 6. 冒烟与测试

- `scripts/smoke-cli.mjs`：真实子进程跑两条路径（echo 闭环、`--yes` 写入放行），断言退出码与关键输出。
- `apps/cli/test/args.test.ts`：参数解析、帮助/版本、非法输入。
- `npm run verify` 已包含 build + smoke。

跨平台注意：不要在脚本里硬编码 `/bin/sh`；冒烟通过 `process.execPath` 启动 Node，避免 shell 差异。Windows 控制台编码由 Node 的 UTF-8 stdout 处理，M1 引入真实进程工具后再验证 GBK 场景。

---

## 7. M0 限制与后续

- 没有 `session list/resume`、`plugin ...`、`serve`、`attach`（M2）。
- 没有持久化：退出即丢失会话；M1-09 接入 JSONL store 后补恢复体验。
- 所有业务动作目前通过宿主对象调用；M2 改为 JSON-RPC 后，CLI 变为纯协议客户端，审批与事件路径保持不变。
- 桌面端不复用本 CLI 的渲染器，而是按同一协议实现自己的客户端（M3）。
