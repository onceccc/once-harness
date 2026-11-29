# `@once/desktop`：Electron 薄壳、宿主监管与对话客户端

M3-01（薄壳/监管）与 M3-02（对话客户端）已实现。桌面端只负责窗口、宿主进程监管、安全边界与协议客户端；**不含任何业务逻辑**：权限、工具、模型、存储仍由插件与宿主决定。打包（M3-03）与签名（M3-04）尚未实现。

- 源码：`apps/desktop/`
- 契约来源：[architecture.md §6.3](../../architecture.md#63-进程形态)
- 相关模块：[protocol.md](protocol.md)（WebSocket 与 endpoint）、[host.md](host.md)（宿主装配）、[security.md](../security.md)

---

## 1. 进程与边界

```text
Electron main（dist/main.js）
├─ app://once 本地协议（只服务 renderer/ 与 dist/client/）
├─ BrowserWindow（sandbox + contextIsolation，无 Node）
│    └─ preload.cjs：仅暴露 window.once.bootstrap / onHostState
├─ HostSupervisor（纯 Node 逻辑）
│    └─ utilityProcess.fork(runtime/host-entry.cjs)
│         └─ dynamic import(dist/host-main.js)
│              ├─ createHost（@once/host + 官方插件）
│              └─ createWsServer（127.0.0.1 + token）
└─ 内部 IPC：ready / error（子 → 父）、shutdown（父 → 子）
```

规则：

- **业务协议只走 WebSocket**：渲染层用 `initialize`、`session.*`、`turn.*`、审批请求；Electron IPC 只传启动信息和宿主状态。
- main 不 import `@once/kernel`；它只依赖 `@once/protocol`（初始化常量与 endpoint 类型）与内部 supervisor。
- 渲染层不能用 Electron IPC 调用宿主；它的 Node 权限为零。
- 桌面宿主与 CLI 共用数据目录与 `host.json`，因此 `once plugin ...` 也能管理桌面宿主。

## 2. 文件地图

| 文件 | 作用 |
| --- | --- |
| `src/main.ts` | app 生命周期、窗口、单实例、会话加固、宿主启动/停止、smoke 编排 |
| `src/supervisor.ts` | 宿主 fork、就绪握手、崩溃重启/退避、stop，纯 Node 可测试 |
| `src/ipc.ts` | main ↔ 宿主内部 IPC 信封与校验；只接受本机回环 endpoint |
| `src/electron-child.ts` | `utilityProcess` 适配器（stdio 转发、消息/退出映射） |
| `src/node-child.ts` | `node:child_process.fork` 适配器，测试用 |
| `src/host-main.ts` | 宿主子进程入口：createHost + WS + ready/error 上报 + 优雅关闭 |
| `src/security.ts` | `webPreferences` 基线、导航/新窗口守卫 |
| `src/app-protocol.ts` | `app://once` 协议：路径白名单、内容类型、防目录穿越 |
| `src/window.ts` | 创建窗口并加载 `app://once/index.html` |
| `src/client/` | 渲染层纯逻辑 + DOM 客户端（见第 6 节） |
| `runtime/host-entry.cjs` | CJS 引导：动态 import ESM 宿主入口（utilityProcess 不支持 ESM 入口） |
| `runtime/preload.cjs` | `contextBridge` 最小桥 |
| `renderer/` | HTML 骨架与样式；无内联脚本 |

渲染层模块：

| 文件 | 作用 |
| --- | --- |
| `client/protocol.ts` | 浏览器 WebSocket JSON-RPC 客户端：initialize、请求/响应、通知、服务端请求、超时与关闭 |
| `client/state.ts` | 会话状态折叠：turn、流式文本/推理、工具事件、消息提交、按 `seq` 去重 |
| `client/timeline.ts` | 摊平成消息与工具卡；工具结果按 `callId` 回填 |
| `client/format.ts` | 时间、标题、JSON、diff 分色等纯展示辅助 |
| `client/app.ts` | DOM 装配、会话列表、审批弹窗、重连、状态发布（smoke 用） |
| `client/types.ts` | 渲染层本地协议形状（不引入宿主运行时） |

## 3. 内部 IPC

| 方向 | 消息 | 说明 |
| --- | --- | --- |
| 宿主 → main | `{ type: 'ready', ipcVersion: 1, endpoint, plugins, capabilities, protocolVersion }` | 宿主完成 Host + WS 初始化；endpoint 含 `url/token/pid/startedAt` |
| 宿主 → main | `{ type: 'error', ipcVersion: 1, message }` | 启动失败；随后进程退出 |
| main → 宿主 | `{ type: 'shutdown' }` | 优雅关闭：WS close → host close → exit |

- `HOST_IPC_VERSION = 1`，与对外 `PROTOCOL_VERSION` 独立；只允许本机回环 `ws://127.0.0.1|localhost|[::1]` endpoint。
- 宿主兼容两种父进程通道：Electron `process.parentPort` 与 Node `process.send`（集成测试用同一入口）。

## 4. 监管状态机

```text
stopped → starting → ready
              │         │
              ▼         ▼
          restarting ←（非预期退出 / error / ready 超时）
              │
              └─→ starting … → failed（连续失败超限）

ready/restarting → stopping → stopped（显式 stop；不重启）
```

重启策略（默认）：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `maxRestarts` | 5 | 连续失败超过该值进入 `failed`，`start()` 的等待 promise 拒绝 |
| `baseDelayMs` / `maxDelayMs` | 500 / 8000 | 指数退避 |
| `stableMs` | 30000 | 就绪后稳定运行达到该时长，失败计数清零 |
| `readyTimeoutMs` | 20000 | 未收到 `ready` 视为启动失败 |
| `stopTimeoutMs` | 5000 | 发送 shutdown 后等待退出；再超时强制 kill 并放弃 |

- 每次重启都会换端口与 token；`HostSupervisor.snapshot()` 在状态变化时通过 `onState` 推送，main 原样广播给渲染层。
- 非预期退出会清空 `endpoint`，渲染层据此断开；重启完成后重新连接。
- 显式 `stop()` 清空重启计时器，不会把用户退出误判为崩溃。

## 5. 渲染层加载与安全

`app://once` 由 main 在 ready 后注册：

- 只服务 `renderer/`（`/index.html`、`/style.css`）与 `dist/client/`（`/client/*.js`）；其他路径 404，目录穿越 403。
- 使用 `registerSchemesAsPrivileged({ standard, secure, supportFetchAPI, corsEnabled })`，页面有稳定 Origin 且可以使用 ES 模块。
- 不给 `file://` 打开额外的文件访问开关。

`windowWebPreferences()` 固定为：

| 选项 | 值 | 目的 |
| --- | --- | --- |
| `nodeIntegration` | `false`（含 worker/subframe） | 渲染层无 Node |
| `contextIsolation` | `true` | preload 与页面上下文隔离 |
| `sandbox` | `true` | Chromium 沙箱 |
| `webviewTag` | `false` | 禁止内嵌 webview |
| `webSecurity` | `true`；`allowRunningInsecureContent:false` | 不放行混合内容 |
| `preload` | `runtime/preload.cjs` | 唯一特权桥 |
| `backgroundThrottling` | `false` | 窗口隐藏/最小化时仍接收流式事件 |

- `guardWebContents()`：拒绝所有 `window.open`；`will-navigate` 只允许 `file:` 与 `app://once`。
- `session.defaultSession` 的权限请求与权限检查一律拒绝。
- CSP：`default-src 'none'; script-src 'self'; style-src 'self'; connect-src ws://127.0.0.1:* ws://localhost:*; base-uri 'none'; form-action 'none'; frame-src 'none'`。
- preload 只暴露 `bootstrap()` 与 `onHostState(callback)`；不暴露 `ipcRenderer`、`require` 或 Node API。
- 所有模型/工具内容通过 `textContent` 写入；静态门禁禁止 `innerHTML`、`insertAdjacentHTML`、`eval`、`new Function`。

## 6. 对话客户端（M3-02）

### 状态折叠

`applySessionEvent` 与内核会话折叠保持一致：

| 事件 | 客户端行为 |
| --- | --- |
| `turn.started` | 追加 user 消息；status = running；新建 live turn |
| `text.delta` / `reasoning.delta` | 追加到 live 文本（按 `seq` 去重） |
| `tool_call.start` / `tool_call.delta` | 生成/增长实时工具参数 |
| `tool.requested` / `tool.decided` / `tool.completed` | 更新工具状态；`tool.completed` 追加 tool 消息 |
| `message.committed` | 追加消息；assistant 提交后清空 live 文本 |
| `turn.finished` | status = idle / interrupted；清空 live 与 pendingApproval |

- `seq` 小于等于当前状态的实时事件被忽略；`session.subscribe` 的快照是 `seq` 时刻状态。
- `buildTimeline` 把消息摊平成用户气泡、助手气泡与工具卡；工具结果按 `callId` 回填，不单独渲染成一条消息。

### 会话

- 启动后 `session.list` 拉取会话列表，按 `updatedAt` 倒序。
- 新建：`session.create` → `session.subscribe`。
- 选择/重连：`session.resume`（重建 hub 句柄）→ `session.subscribe` 取快照；恢复历史与 `pendingApproval`。
- 提交：`turn.submit`；运行中禁用输入并显示取消按钮（`turn.cancel`）。
- `turn.finished` 后刷新会话列表。

### 审批

- 服务端请求 `approval.request` 转成弹窗；展示工具名、风险、`preview.title/detail`、diff 与参数。
- 按钮回包 `{ allowed, scope: 'once' | 'session' }` 或 `{ allowed: false, reason }`；Esc 等同拒绝。
- `approval.cancelled`、宿主断开、切换会话、turn 结束都会关闭弹窗并清理挂起的响应。
- 快照中的 `pendingApproval` 与服务端随后发来的同一 `requestId` 去重，共用一个 promise。

### 插件与重连

- `initialize` 返回插件列表；`plugins.changed` 增量更新状态与 `lastError`。
- 宿主重启时 main 推送无 endpoint 的快照，客户端断开并显示「宿主重启中」；新 endpoint 到达后重连、重新 initialize、resume 当前会话并重新订阅。
- 断线期间不缓存 delta；重连以快照为准（与 architecture §6.1 一致）。

## 7. 启动、崩溃与恢复

1. `startHost()` 创建 supervisor，入口为 `runtime/host-entry.cjs`，env 传入 `ONCE_DESKTOP_DATA_DIR` 与 `ONCE_DESKTOP_CWD`。
2. 宿主进程创建 Host（默认 mock Provider + 官方插件，store 为 JSONL）并启动 WS；写 `<dataDir>/run/host.json`。
3. 渲染层 `bootstrap()` 拿到当前快照；`onHostState` 订阅后续变化，`initialize` 后加载会话。
4. 宿主崩溃：supervisor 广播 `restarting`（无 endpoint），按退避重启；新宿主读到同一数据目录，store 的 stale 锁接管保证可恢复；渲染层收到新 endpoint 后重连并 resume。
5. 用户关闭窗口：`before-quit` 先 `stop()` 宿主（WS 关闭并删除自己的 endpoint 文件），再退出 app。

## 8. 测试与验证

| 测试 | 覆盖 |
| --- | --- |
| `test/supervisor.test.ts` | 握手、非本机 endpoint 拒绝、崩溃重启与退避、error/超时、failed、stop 与强制终止、等待重启时 stop |
| `test/host-process.test.ts` | 真实宿主子进程：WS initialize、会话提交、JSONL 落盘、SIGKILL 重启、`session.resume`、endpoint 删除 |
| `test/security.test.ts` | 窗口选项、导航守卫、CSP/无内联脚本、渲染层无 Node、preload 最小面 |
| `test/client-state.test.ts` | 事件折叠、seq 去重、工具卡回填、审批快照、diff/JSON/标题辅助 |
| `test/client-protocol.test.ts` | token query、initialize、请求/通知/服务端请求、超时、关闭、错误响应 |
| `apps/desktop/scripts/smoke.mjs` | 真实 Electron：新建会话、echo 工具轮次、审批 diff + 允许、杀宿主后重启、快照恢复、会话/插件 DOM 校验 |

`npm run verify` 末尾执行 `npm run smoke:desktop`；macOS 与 Windows CI 都会真实启动 Electron（隐藏窗口，禁用 GPU）。

## 9. 已知限制

- 消息按纯文本展示，不做 Markdown 渲染；长输出有截断，完整内容仍可从会话事件恢复。
- 没有工作目录选择器；会话 cwd 来自宿主配置。设置界面与真实模型配置仍依赖 `~/.once/config.json`。
- 插件面板只读，不提供 enable/disable/reload 按钮；CLI 与协议已具备这些能力。
- 未打包：直接以 `electron apps/desktop` 运行；asar、图标、dmg/NSIS 属于 M3-03。
- 打包后插件的 Node 原生模块 ABI 需要插件作者按 Electron 版本构建或走 sidecar（architecture §6.3）。
- 桌面宿主与 CLI 共用数据目录时遵守单写者：桌面宿主启动失败会进入重启/失败状态，`lastError` 显示占用方。
