# 运行与排障

适用于 M1 + M2 当前实现：默认发行版、真实 Provider、文件/Shell 工具、JSONL 恢复、插件热启停与 WS 守护进程。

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

### 2.1 桌面端配置模型

启动桌面后：

- 输入框左侧的下拉框列出 `models.list` 返回的 Provider/model；运行中的 turn 结束前禁用切换。
- 没有已配置 Provider，或宿主因缺少钥匙串/环境变量启动失败时，自动弹出「配置模型」；齿轮按钮可随时重开。
- 保存后 main 把 Key 写入系统钥匙串，只把 `${keychain:NAME}` 写进 `~/.once/config.json`，随后重启宿主；界面会自动重连。
- 也可手动执行下面的钥匙串命令并编辑配置，效果相同。

### 2.2 钥匙串凭据（M4-01）

```bash
once keychain set ANTHROPIC_API_KEY     # 隐藏输入；也可 echo -n KEY | once keychain set NAME
once keychain get ANTHROPIC_API_KEY     # 输出到 stdout，未找到退出码 1
once keychain delete ANTHROPIC_API_KEY
```

- 存储位置：macOS Keychain / Windows Credential Manager，服务名固定 `once-harness`。
- 配置里只写 `"apiKey": "${keychain:ANTHROPIC_API_KEY}"`；条目不存在时回退同名环境变量并在启动日志告警，两者都没有则启动失败（只报名字）。
- 只接受可打印 ASCII，长度 ≤ 8192；密钥不进 argv、shell 历史或日志。
- 拿到真实 key 后可用 `npm run smoke:real` 验收（见 §9）。

### 2.3 审计导出（M4-05）

```json
{
  "plugins": ["@once/plugin-audit-export"],
  "pluginsConfig": {
    "@once/plugin-audit-export": { "enabled": true, "mode": "metadata" }
  }
}
```

- 默认关闭；`enabled: true` 才会写文件，且只写本地，不发网络。
- 输出：`<dataDir>/plugins/@once/plugin-audit-export/audit/events-YYYY-MM-DD.jsonl`（UTC 分日，0600）。
- `mode: redacted` 写完整事件（字段名与常见凭据形态已脱敏）；`mode: metadata` 只写类型/计数/决策，适合统计。
- 默认不包含 `text.delta` 等 transient 事件；需要流式增量时设 `includeTransient: true`。
- 审计文件是敏感数据，长期使用需自行清理或归档；不做轮转与加密。

### 2.4 进程隔离（M4-03）

```json
{
  "plugins": ["@once/plugin-sidecar"],
  "pluginsConfig": {
    "@once/plugin-sidecar": {
      "module": "/abs/path/plugin.mjs",
      "capabilities": ["tools", "hooks"]
    }
  }
}
```

- 子进程加载 `module`，父进程按 `ready.manifest` 注册代理；工具/Provider/命令/钩子/事件都走既有内核路径。
- 子进程只拿到能力子集（无 store、无 resolveProvider），环境变量按白名单过滤。
- 崩溃/超时/非法消息只让该插件调用失败；`plugin reload` 才会重启子进程。
- 排障：`ONCE_DEBUG=1` 时子进程 stderr 会以 `[sidecar:@once/plugin-sidecar]` 前缀出现在宿主日志。

---

## 3. 守护进程与 attach

```bash
node apps/cli/dist/main.js serve --data-dir /tmp/once-demo
# once serve listening on ws://127.0.0.1:52712
# token: <随机 token>
# endpoint: /tmp/once-demo/run/host.json

node apps/cli/dist/main.js attach ws://127.0.0.1:52712 \
  --token <随机 token> --data-dir /tmp/once-demo
```

- endpoint 文件权限 0600；同一数据目录已有存活宿主时第二个 `serve` 会报 `数据目录已被 pid ... 占用`。
- 缺省 `--token` 时 attach 读取 `<data-dir>/run/host.json`。
- attach 当前完成 initialize、打印插件/能力快照并跟踪 `plugins.changed`；会话订阅/远程 turn/审批已由协议层提供，CLI 交互界面在 M3。
- 插件管理：

```bash
node apps/cli/dist/main.js plugin list --data-dir /tmp/once-demo
node apps/cli/dist/main.js plugin disable @once/plugin-tools-shell --force --data-dir /tmp/once-demo
node apps/cli/dist/main.js plugin enable @once/plugin-tools-shell --data-dir /tmp/once-demo
node apps/cli/dist/main.js plugin add some-mcp-wrapper@1.2.0 --data-dir /tmp/once-demo
node apps/cli/dist/main.js plugin remove @once/plugin-mcp-bridge --data-dir /tmp/once-demo
```

- 优先连接运行中的宿主；没有宿主时使用一次性嵌入式宿主，改动不跨进程保留（安装包本身会留在 `<data-dir>/plugins`）。
- 退出 `serve` 后 endpoint 会被删除；若进程崩溃遗留文件，下一次启动会检测 pid 是否存活并自动接管。

### 3.1 桌面客户端（M3-01 / M3-02）

```bash
npm run build
npx electron apps/desktop            # 打开对话窗口
npm run smoke:desktop                # 真实 Electron 冒烟（隐藏窗口，走完整 UI 流程）
```

- 桌面宿主与 CLI 共用 `~/.once`；可用 `ONCE_DESKTOP_DATA_DIR=/tmp/once-demo` 隔离。
- 宿主运行在 Electron `utilityProcess` 中，崩溃后 main 自动重启（500ms 起指数退避，连续 5 次失败进入 failed）。
- 渲染层通过 `app://once` 加载，沙箱 + 严格 CSP，只走本机 WebSocket；会话、流式消息、工具卡、审批 diff 与插件状态都在同一页面。
- 新建会话后直接输入任务；写入类工具会弹出审批，可「允许一次 / 本会话允许 / 拒绝」。拒绝后模型收到结构化错误并继续。
- 左侧会话列表可切换会话；宿主崩溃重启后，当前会话与列表中的其他会话都能从 store 恢复。
- 退出后 `<dataDir>/run/host.json` 会被删除；崩溃遗留的文件由下一次启动接管。
- 若同一数据目录已有 CLI `serve` 或另一个桌面宿主，桌面宿主启动会失败并显示占用方 pid。
- 桌面默认模型仍是 `mock/scripted`，真实模型请配置 `~/.once/config.json` 的 `model` 与 Provider 密钥。

打包与安装冒烟：

```bash
npm run package:desktop:mac     # dmg -> apps/desktop/.stage/out
npm run package:desktop:win     # NSIS（需在 Windows 运行）
npm run smoke:packaged          # 运行未安装的打包产物
npm run smoke:installer         # 挂载 dmg / 静默安装 NSIS 后运行
```

- 产物在 `apps/desktop/.stage/out/`；`.stage/` 不进入仓库。
- 未签名构建首次运行会被系统提示；签名与公证配置见 [signing.md](signing.md)，需要证书 secrets。
- `npm run report:signature` 打印当前产物的签名/公证状态；`-- --require-signed` 用于发布门禁。

发布：

```bash
git tag v0.3.0 && git push origin v0.3.0   # 触发 release.yml
npm run release:notes -- v0.3.0 /tmp/notes.md apps/desktop/.stage/out
npm run release:checksums -- apps/desktop/.stage/out
```

- tag 运行会创建 **draft** release；检查 checksum、签名状态与安装说明后再手动发布。
- 流程与版本注入细节见 [release.md](release.md)。

---

## 4. 审批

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

## 5. 退出码

| 码 | 含义 |
| ---: | --- |
| 0 | 正常结束（stop） |
| 1 | turn 以 error 结束，或启动失败 |
| 2 | 参数错误 |
| 130 | 用户取消（aborted / SIGINT） |

---

## 6. 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `没有可用的 Provider: mock/scripted` | 模型前缀没有对应 Provider 插件，或 Provider 装载失败 | 用默认 `mock/scripted`；检查 `pluginStates()` / 日志中的 failed 原因 |
| `[permission_denied] 非交互模式且未开启 --yes` | 非 TTY 环境触发审批 | 加 `--yes`，或在交互终端运行并选择 y/s |
| `[tool_unavailable]` | 工具被卸载/暂停，或名字不在注册表 | 检查插件状态：是否 disabled / failed / 被上下文白名单过滤 |
| `[tool_not_allowed]` | 上下文插件把工具从白名单过滤掉 | 检查 `context.build` 策略 |
| `session_busy` | 同一会话并发提交 turn | 等当前 turn 结束或取消；不要并发调用 `session.run` |
| `审批超时` | 审批客户端未响应（默认 300s） | 选择响应或取消；可调整 `limits.approvalTimeoutMs` |
| `工具 X 执行超时` | 超过 `toolTimeoutMs` | 检查工具实现是否响应 abort；必要时调大限制 |
| 插件状态 `failed` | setup 抛错/超时/工具名冲突 | 看 `lastError`；修复后 `plugin enable/reload` 或重启宿主 |
| 输出为乱码 | 终端编码与输出不一致 | M0 CLI 全 UTF-8；Windows 终端确认代码页/字体，M1 统一由 platform 处理 |
| `npm run typecheck` 找不到模块 | 未 `npm install` 或未构建 | `npm install && npm run build` |
| 桌面宿主反复 `restarting` 后 `failed` | 数据目录被其他宿主占用、插件 setup 失败或 Node ABI 不匹配 | 看渲染页 `lastError` 与宿主日志；关闭占用进程或调整插件 |
| `smoke:desktop` 提示找不到 Electron | 依赖未安装或二进制下载失败 | `npm install`；CI 中检查网络与 npm 缓存 |
| 启动告警「钥匙串未提供 NAME，已回退到环境变量」 | `${keychain:NAME}` 缺失，env 有同名变量 | `once keychain set NAME` 写入钥匙串 |
| `引用了未设置的钥匙串条目` | 钥匙串与 env 都没有 | 按提示写入钥匙串；配置只写占位符 |
| `当前平台不支持系统钥匙串` | 在非 macOS / Windows 上使用 `${keychain:...}` | 改用 `${env:NAME}` |

---

## 7. 调试

- `ONCE_DEBUG=1`：宿主输出 debug 日志（stderr）。
- 日志位置：CLI 下 stdout 是事件渲染，stderr 是日志；不要把日志写进 stdout。
- 事件流：测试中可用 `harness.subscribe` 收集；启用 store 时会话事件落到 JSONL。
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

## 8. 清理与重置

- `dist/` 可安全删除；`npm run build` 重建。
- `node_modules/` 可删除；`npm ci` 重建（需要 `package-lock.json`）。
- 会话与锁写在 `~/.once/`：`sessions/`、`run/host.json`；测试与桌面冒烟使用临时目录。
- 不要手动编辑 `package-lock.json`。

---

## 9. 真实模型验收（M1）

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

## 10. 当前能力提醒

- 会话恢复需要启用 `plugin-store-jsonl`；`--no-config` 且未启用 store 时只能内存会话。
- 默认模型仍是 `mock/scripted`；真实 Provider 需要配置密钥与 `--model`。
- 文件/Shell 工具已可用；`demo_write` 仍是不落盘的演示工具。
- 宿主支持 drain / enable / disable / reload 与转 JSON-RPC；CLI 提供 `once plugin ...`。
- WS 传输、会话订阅、远程提交与审批路由已可用。
- 桌面客户端已可用（M3-01..05）：窗口 + 宿主监管 + 会话/流式消息/工具卡/审批/插件状态；dmg / NSIS 安装包与发布流水线已实现。
- 钥匙串凭据已可用（M4-01）：`${keychain:NAME}` + `once keychain set/get/delete`，缺失回退 env 并告警。

面向最终用户的安装、模型配置、插件管理与排障见 [user-guide.md](../user-guide.md)。

规划见 [roadmap.md](../roadmap.md)；当前状态见 [progress.md](../progress.md)。
