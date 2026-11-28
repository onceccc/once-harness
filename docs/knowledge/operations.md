# 运行与排障

适用于当前 M0 演示发行版。真实 Provider、文件工具、持久化与会话恢复在 M1 之后才有。

---

## 1. 安装与构建

要求 Node ≥ 24（测试使用原生 TypeScript 类型剥离）。

```bash
npm install
npm run build
```

常用命令：

| 命令 | 说明 |
| --- | --- |
| `npm run verify` | typecheck + 静态门禁 + 测试 + CLI 冒烟 |
| `npm run check` | 只跑架构/知识库门禁 |
| `npm test` | 构建并跑全部测试 |
| `npm run smoke` | 只跑 CLI 闭环（需先构建） |

---

## 2. 直接运行

```bash
node apps/cli/dist/main.js run "hello" --yes
node apps/cli/dist/main.js chat --yes
node apps/cli/dist/main.js --help
```

`npm link` 或安装后可使用 `once` 命令。

演示行为：

| 输入 | 工具 | 是否需要审批 |
| --- | --- | --- |
| `hello` | `echo`（只读） | 否 |
| `write: 内容` | `demo_write` | 默认是；`--yes` 放行 |
| `chat` 中输入 `exit` / `quit` | — | 退出 |

`chat` 的每次输入都会提交一个 turn；Ctrl+C 取消当前 turn，空闲时退出。

---

## 3. 审批

不加 `--yes` 时，`demo_write` 会询问：

```text
允许执行？[y] 本次 / [s] 本会话 / [N] 拒绝:
```

- `y`：仅本次
- `s`：本会话内同一工具不再询问（策略插件通过 `approval.resolved` 记忆）
- 其它/回车：拒绝
- 非 TTY 且未加 `--yes`：直接拒绝，避免卡住

`--yes` 不是内核旁路：它把演示策略配置为 `allow`，内核仍产生 `tool.decided` 事件。

---

## 4. 退出码

| 码 | 含义 |
| ---: | --- |
| 0 | 正常结束（stop） |
| 1 | turn 以 error 结束，或启动失败 |
| 2 | 参数错误 |
| 130 | 用户取消（aborted / SIGINT） |

---

## 5. 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `没有可用的 Provider: mock/scripted` | 模型前缀没有对应 Provider 插件，或 Provider 装载失败 | 用默认 `mock/scripted`；检查 `pluginStates()` / 日志中的 failed 原因 |
| `[permission_denied] 非交互模式且未开启 --yes` | 非 TTY 环境触发审批 | 加 `--yes`，或在交互终端运行并选择 y/s |
| `[tool_unavailable]` | 工具被卸载/暂停，或名字不在注册表 | 检查插件状态；M0 无热插拔，通常说明该插件装载失败 |
| `[tool_not_allowed]` | 上下文插件把工具从白名单过滤掉 | 检查 `context.build` 策略 |
| `session_busy` | 同一会话并发提交 turn | 等当前 turn 结束或取消；不要并发调用 `session.run` |
| `审批超时` | 审批客户端未响应（默认 300s） | 选择响应或取消；可调整 `limits.approvalTimeoutMs` |
| `工具 X 执行超时` | 超过 `toolTimeoutMs` | 检查工具实现是否响应 abort；必要时调大限制 |
| 插件状态 `failed` | setup 抛错/超时/工具名冲突 | 看 `lastError`；M0 不重试，修改后重启宿主 |
| 输出为乱码 | 终端编码与输出不一致 | M0 CLI 全 UTF-8；Windows 终端确认代码页/字体，M1 统一由 platform 处理 |
| `npm run typecheck` 找不到模块 | 未 `npm install` 或未构建 | `npm install && npm run build` |

---

## 6. 调试

- `ONCE_DEBUG=1`：宿主输出 debug 日志（stderr）。
- 日志位置：CLI 下 stdout 是事件渲染，stderr 是日志；不要把日志写进 stdout。
- 事件流：测试中可用 `harness.subscribe` 收集；M0 CLI 不落盘，退出即丢失。
- 插件状态：`host.pluginStates()` 返回 `{ id, state, lastError? }`。
- 会话：`session.view()` 返回消息历史与状态；`session.lastSeq()` 返回当前序号。
- 取消：`session.cancel()` / `harness.cancelTurn(turnId)`。

示例：用测试宿主观察一次闭环（不写文件）：

```ts
const { harness, events } = createTestKernel();
await loadPlugin(harness, providerPlugin('prov', script.provider));
await loadPlugin(harness, toolsPlugin('tools', [testTool({ name: 'echo' })]));
const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
await session.run('hello');
console.log(events.map((event) => event.type));
```

---

## 7. 清理与重置

- `dist/` 可安全删除；`npm run build` 重建。
- `node_modules/` 可删除；`npm ci` 重建（需要 `package-lock.json`）。
- M0 不写数据目录；`dataDir` 只作为字符串传给插件。M1-09 起才真正写入 `~/.once/sessions`。
- 不要手动编辑 `package-lock.json`。

---

## 8. 真实模型验收（M1）

需要外部 API 与费用，默认不进入 CI：

```bash
ANTHROPIC_API_KEY=... npm run smoke:real
OPENAI_API_KEY=... npm run smoke:real -- --provider openai
DEEPSEEK_API_KEY=... npm run smoke:real -- --provider deepseek
npm run smoke:real -- --model anthropic/claude-opus-5-5
```

脚本会：

1. 在临时目录创建一个小型 Node 项目（`src/value.js` + `test.mjs`）；
2. 用真实 Provider + 文件/Shell/策略/提示词/存储插件启动宿主；
3. 要求模型读取文件、把 `value` 改为 2、运行测试；
4. 校验文件内容、测试退出码与工具使用，打印 transcript 摘要；
5. 成功退出 0，失败退出 1。

说明：

- 会向所选模型厂商发送工作区内容；仅在确认后运行。
- 策略使用 `allow`（高危命令仍拒绝），因此不需要交互审批。
- 数据目录是临时目录，结束后删除；不读取用户配置（`configFiles: false`）。
- DeepSeek 使用 OpenAI 兼容 Provider：默认 `openai/deepseek-chat`，baseUrl `https://api.deepseek.com`，并关闭 `stream_options` 以兼容网关。
- 无密钥时脚本以退出码 2 提前终止，不会发起请求。

## 9. M0/M1 能力提醒

- 没有会话恢复：进程退出后无法 `resume`。
- 默认模型仍是 `mock/scripted`；真实 Provider 需要配置密钥与 `--model`。
- 没有文件/Shell 工具：`demo_write` 不落盘。
- 没有插件安装/热插拔：`once plugin ...` 不存在。
- 没有桌面端与安装包。

规划见 [roadmap.md](../roadmap.md)；当前状态见 [progress.md](../progress.md)。
