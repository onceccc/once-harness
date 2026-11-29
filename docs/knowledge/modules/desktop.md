# `@once/desktop`：Electron 薄壳与宿主监管

M3-01 已实现。桌面端只负责窗口、宿主进程监管与安全边界；**不含任何业务逻辑**，对话界面（M3-02）、打包（M3-03）与签名（M3-04）尚未实现。

- 源码：`apps/desktop/`
- 契约来源：[architecture.md §6.3](../../architecture.md#63-进程形态)
- 相关模块：[protocol.md](protocol.md)（WebSocket 与 endpoint）、[host.md](host.md)（宿主装配）、[security.md](../security.md)

---

## 1. 进程与边界

```text
Electron main（dist/main.js）
├─ BrowserWindow（file://renderer，sandbox + contextIsolation，无 Node）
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
| `src/window.ts` | 创建窗口并加载 `renderer/index.html` |
| `runtime/host-entry.cjs` | CJS 引导：动态 import ESM 宿主入口（utilityProcess 不支持 ESM 入口） |
| `runtime/preload.cjs` | `contextBridge` 最小桥 |
| `renderer/` | 状态页（CSP、无内联脚本、只用 WebSocket）；M3-02 替换为对话 UI |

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

## 5. 渲染层与安全

`windowWebPreferences()` 固定为：

| 选项 | 值 | 目的 |
| --- | --- | --- |
| `nodeIntegration` | `false`（含 worker/subframe） | 渲染层无 Node |
| `contextIsolation` | `true` | preload 与页面上下文隔离 |
| `sandbox` | `true` | Chromium 沙箱 |
| `webviewTag` | `false` | 禁止内嵌 webview |
| `webSecurity` | `true`；`allowRunningInsecureContent:false` | 不放行混合内容 |
| `preload` | `runtime/preload.cjs` | 唯一特权桥 |

- `guardWebContents()`：拒绝所有 `window.open`；`will-navigate` 只允许 `file:` 与 `app://once`。
- `session.defaultSession` 的权限请求与权限检查一律拒绝。
- CSP：`default-src 'none'; script-src 'self'; style-src 'self'; connect-src ws://127.0.0.1:* ws://localhost:*; base-uri 'none'; form-action 'none'`。
- preload 只暴露 `bootstrap()` 与 `onHostState(callback)`；不暴露 `ipcRenderer`、`require` 或 Node API。
- smoke 会在渲染层执行检查：`require`/`module` 为 `undefined`、页面协议为 `file:`、`window.once` 的键只有 `bootstrap` 与 `onHostState`。

## 6. 启动、崩溃与恢复

1. `startHost()` 创建 supervisor，入口为 `runtime/host-entry.cjs`，env 传入 `ONCE_DESKTOP_DATA_DIR` 与 `ONCE_DESKTOP_CWD`。
2. 宿主进程创建 Host（默认 mock Provider + 官方插件，store 为 JSONL）并启动 WS；写 `<dataDir>/run/host.json`。
3. 渲染层 `bootstrap()` 拿到当前快照；`onHostState` 订阅后续变化。
4. 宿主崩溃：supervisor 广播 `restarting`（无 endpoint），按退避重启；新宿主读到同一数据目录，store 的 stale 锁接管保证可恢复；渲染层收到新 endpoint 后重新 initialize。
5. 用户关闭窗口：`before-quit` 先 `stop()` 宿主（WS 关闭并删除自己的 endpoint 文件），再退出 app。

当前渲染层只展示宿主/连接状态；会话列表、流式消息、工具卡与审批 diff 在 M3-02 通过同一 WebSocket 协议实现。

## 7. 测试与验证

| 测试 | 覆盖 |
| --- | --- |
| `test/supervisor.test.ts` | 握手、非本机 endpoint 拒绝、崩溃重启与退避、error/超时、failed、stop 与强制终止、等待重启时 stop |
| `test/host-process.test.ts` | 真实宿主子进程：WS initialize、会话提交、JSONL 落盘、SIGKILL 重启、`session.resume`、endpoint 删除 |
| `test/security.test.ts` | 窗口选项、导航守卫、CSP/无内联脚本、渲染层无 Node、preload 最小面 |
| `apps/desktop/scripts/smoke.mjs` | 真实 Electron：utilityProcess 宿主、渲染层 WS 连接、杀宿主后自动重启与重连、退出后 endpoint 清理 |

`npm run verify` 末尾执行 `npm run smoke:desktop`；因此 macOS 与 Windows CI 都会真实启动 Electron（隐藏窗口，禁用 GPU）。

## 8. 已知限制

- 渲染层还没有会话与审批 UI（M3-02）；当前状态页只做链路验证。
- 未打包：直接以 `electron apps/desktop` 运行；asar、图标、dmg/NSIS 属于 M3-03。
- 打包后插件的 Node 原生模块 ABI 需要插件作者按 Electron 版本构建或走 sidecar（architecture §6.3）。
- 桌面默认 mock Provider；真实模型通过 `~/.once/config.json` 或后续设置界面配置。
- 宿主与 CLI 共用数据目录时遵守单写者：桌面宿主启动失败会进入重启/失败状态，`lastError` 显示占用方。
