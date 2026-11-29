# `@once/desktop`：Electron 薄壳、宿主监管与对话客户端

M3-01（薄壳/监管）、M3-02（对话客户端）与 M3-03（打包）已实现；签名/公证（M3-04）尚未实现。桌面端只负责窗口、宿主进程监管、安全边界与协议客户端；**不含任何业务逻辑**：权限、工具、模型、存储仍由插件与宿主决定。

- 源码：`apps/desktop/`
- 契约来源：[architecture.md §6.3](../../architecture.md#63-进程形态)
- 相关模块：[protocol.md](protocol.md)（WebSocket 与 endpoint）、[host.md](host.md)（宿主装配）、[security.md](../security.md)

---

## 1. 进程与边界

```text
Electron main（dist/main.js）
├─ app://once 本地协议（只服务 renderer/、dist/client/ 与 plugin-docs.json）
├─ BrowserWindow（sandbox + contextIsolation，无 Node）
│    └─ preload.cjs：仅暴露 window.once.bootstrap / onHostState / configureProvider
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
| `src/provider-setup.ts` | Provider 引导：校验输入、写系统钥匙串、合并 `~/.once/config.json`（0600），不落明文 |
| `src/launcher/app-protocol.ts` | `app://once` 协议：路径白名单、内容类型、防目录穿越；含 `/ui-plugins/<id>/...` 内置 UI 插件资产路由 |
| `src/launcher/builtin-ui-plugins.ts` | 内置 UI 插件资产根：解析 `@once/plugin-ui-default` 的包目录，Phase 1 不扫描用户目录 |
| `src/window.ts` | 创建窗口并加载 `app://once/index.html` |
| `src/client/` | 渲染层纯逻辑 + DOM 客户端（见第 6 节） |
| `runtime/host-entry.cjs` | CJS 引导：动态 import ESM 宿主入口（utilityProcess 不支持 ESM 入口） |
| `runtime/preload.cjs` | `contextBridge` 最小桥 |
| `renderer/` | HTML 骨架与样式；无内联脚本 |
| `electron-builder.yml` | appId、图标、dmg/NSIS、asar 与解包规则 |
| `scripts/stage.mjs` | 把产物与 workspace 依赖物化为自包含 staging |
| `scripts/smoke-packaged.mjs` | 运行打包后的 `.app` / `win-unpacked` |
| `scripts/smoke-installer.mjs` | 挂载 dmg 或静默安装 NSIS 后启动 |
| `build/icon.png` | 1024px 图标；由 `scripts/make-icon.mjs` 生成 |

渲染层模块：

| 文件 | 作用 |
| --- | --- |
| `client/protocol.ts` | 浏览器 WebSocket JSON-RPC 客户端：initialize、请求/响应、通知、服务端请求、超时与关闭 |
| `client/state.ts` | 会话状态折叠：turn、流式文本/推理、工具事件、消息提交、按 `seq` 去重 |
| `client/timeline.ts` | 摊平成消息与工具卡；工具结果按 `callId` 回填 |
| `client/app.ts` | UI shell：协议连接、会话折叠、审批路由、动作与状态快照；不拥有布局 |
| `client/ui/registry.ts` | 内置 UI 插件白名单（`@once/plugin-ui-default`）与 `/ui-plugins/...` 动态加载器 |
| `client/types.ts` | 渲染层本地协议形状（不引入宿主运行时） |

UI 实现不在本包：契约在 `packages/ui-sdk`，默认 workbench 在 `plugins/ui-default`。桌面只保留 shell、白名单与资产路由；`renderer/index.html` 只保留 `#root`、CSP 与启动脚本，模板/样式由内置 UI 插件提供。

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

- 只服务 `renderer/`（`/index.html`）、`dist/client/`（`/client/*.js`）、构建产物 `/plugin-docs.json` 与内置 `/ui-plugins/<id>/...`；其他路径 404，目录穿越 403。样式不再由 `renderer/` 提供，改由内置 UI 插件通过 `/ui-plugins/@once/plugin-ui-default/dist/style.css` 注入。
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
- preload 只暴露 `bootstrap()`、`onHostState(callback)` 与 `configureProvider(input)`；不暴露 `ipcRenderer`、`require` 或 Node API。`configureProvider` 只转发到 main 的白名单 handler，参数在 main 侧再次校验。
- 所有模型/工具内容通过 `textContent` 写入；静态门禁禁止 `innerHTML`、`insertAdjacentHTML`、`eval`、`new Function`。

## 6. 对话客户端（M3-02）

### 状态折叠

`applySessionEvent` 与内核会话折叠保持一致：

| 事件 | 客户端行为 |
| --- | --- |
| `session.model.changed` | 更新当前会话模型与侧栏摘要 |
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
- 选择/重连：**先 `session.subscribe`**；只有返回未知会话（宿主重启后 hub 已清空）才 `session.resume` 重建句柄，再 subscribe。直接 resume 会与内核中仍存在的句柄冲突（`会话已存在`）。
- 恢复历史与 `pendingApproval` 以 subscribe 快照为准。
- 提交：`turn.submit`；运行中禁用输入并显示取消按钮（`turn.cancel`）。
- `turn.finished` 后刷新会话列表。

### 模型选择与 API Key 引导

- 输入框左侧是模型下拉框：连接后调用 `models.list`，按 `<provider>/<model>` 分组，只列已配置 Provider 的模型；未配置 Provider 不展示。当前会话/默认模型若来自未配置 Provider（例如已有 mock 会话），只保留该一个回退项。
- 无会话时选择只影响下一个 `session.create({ model })`；有会话且空闲时调用 `session.setModel`，服务端写入 durable 的 `session.model.changed`，侧栏与重开后的会话都沿用。turn 运行中禁用切换，避免请求被内核拒绝。
- 最后一次选择写入 `localStorage`（`once.model.selected`），仅用于无会话时的默认值；会话自身的模型以服务端事件为准。
- `configured=false` 的 Provider 不阻止选择，但发送时 Provider 会报缺少 Key；引导弹窗负责修复。
- 没有任何已配置 Provider（或宿主因缺少钥匙串/环境变量启动失败）时自动弹出「配置模型」：Anthropic / OpenAI / OpenAI 兼容网关三选一，输入 Key；兼容网关额外要求 Base URL 与模型名。
- 保存走 `window.once.configureProvider` → main 的 `once:provider-setup` handler：校验发送者与字符集 → `keychainSet` → 合并配置文件（只写 `${keychain:NAME}`）→ 重启宿主。密钥不进入渲染层存储、配置或日志。
- 模型跟随规则：换 Provider（含 Anthropic ↔ OpenAI 兼容）或模型不再属于新配置时，`model` 切到目标模型；同一 Provider 下保留用户已选模型（Anthropic 任意模型、OpenAI 默认列表、兼容网关同一 id）。OpenAI / DeepSeek / 兼容网关共用 `@once/plugin-provider-openai` 与 `OPENAI_API_KEY`，后配置的会替换前一个端点。
- 重启重连后，若当前是**没有消息**的会话，自动切到引导写入的模型一次；已有历史的会话保持原模型，由用户显式切换。
- 用户关闭引导后记录 `once.setup.dismissed`，不再自动打扰；齿轮按钮随时可重新打开。宿主的配置/钥匙串错误会强制重新打开并显示错误。

### 审批

- 服务端请求 `approval.request` 转成弹窗；展示工具名、风险、`preview.title/detail`、diff 与参数。
- 按钮回包 `{ allowed, scope: 'once' | 'session' }` 或 `{ allowed: false, reason }`；Esc 等同拒绝。
- `approval.cancelled`、宿主断开、切换会话、turn 结束都会关闭弹窗并清理挂起的响应。
- 快照中的 `pendingApproval` 与服务端随后发来的同一 `requestId` 去重，共用一个 promise。

### 布局与 activity bar

- 侧栏最左侧是竖向 activity bar（`role="tablist"`，`aria-orientation="vertical"`），图标依次为「会话 / 插件」，角标显示数量；同一时间只渲染一个面板，会话与插件列表都不常驻。
- 侧栏与主区之间有一条 `role="separator"` 分割线；约束：侧栏 240px 起（含 48px activity bar），且给主区至少保留 420px。
- 拖动结束写入 localStorage（`once.layout.sidebar-width`）；双击恢复默认，聚焦后方向键可调整（Shift 三倍步长）。
- 插件列表每行显示名称 + 第二行功能说明（内置插件由渲染层目录提供，第三方插件未收录时只显示名称）。

### 插件说明

- 点击插件列表项后，主区域切换为 README 视图（隐藏对话区），提供「返回对话」；Esc 也可返回。
- README 由构建脚本 `scripts/build-plugin-docs.mjs` 从各插件 `README.md` 汇总为 `apps/desktop/plugin-docs/plugin-docs.json`，桌面构建时生成，staging 时复制进应用。
- 渲染层通过同源 `fetch('/plugin-docs.json')` 读取（CSP `connect-src 'self'`），按插件 id 取文档；结果缓存，失败显示错误文本。
- `client/markdown.ts` 只创建 DOM 节点并用 `textContent` 写入，支持标题/段落/列表/表格/代码块/行内代码与粗体，不解析 HTML。
- 第三方插件没有 README 时显示「这个插件没有内置 README」。

### 插件与重连

- `initialize` 返回插件列表；`plugins.changed` 增量更新状态与 `lastError`。
- 宿主重启时 main 推送无 endpoint 的快照，客户端断开并显示「宿主重启中」；新 endpoint 到达后重连、重新 initialize、resume 当前会话并重新订阅。
- 断线期间不缓存 delta；重连以快照为准（与 architecture §6.1 一致）。

### UI host 与内置 workbench（Phase 1）

- `renderer/index.html` 是空启动器：只包含 CSP 与 `#root`，并加载 `/client/app.js`；样式由内置 UI 插件注入。
- `client/app.ts` 是 **UI shell**：负责 `initialize`、会话订阅/折叠、审批与服务端请求路由、Provider 引导动作；通过 `UiHost` 提供只读 `UiState` 与 `UiActions`，不查询或修改布局 DOM。
- 内置 UI 插件 `@once/plugin-ui-default`（`plugins/ui-default`）通过 `mount(root, host)` 装载自己的模板与样式，拥有窗口内全部布局、渲染与事件绑定；模板加载失败时 shell 在 `#root` 显示纯文本回退。
- `UiState.session` 同时包含保序的 `messages`（原始消息/块）与派生 `timeline`；`UiRendererRegistry` 接口在 `@once/ui-sdk`，默认实现在 `plugins/ui-default/src/registry.ts`；以 entry kind 为键，支持优先级、异常回退与注销，Phase 1 只注册 `user` / `assistant` / `tool` 默认渲染器。
- Phase 1 只加载桌面白名单中的 `@once/plugin-ui-default`；不扫描 `<dataDir>/plugins`，不加载第三方 UI 代码。同上下文 UI 代码等于完全信任（可读 DOM、取 `window.once`、自声明 admin/approval），因此第三方 UI 必须等独立 origin/独立文档与序列化桥落地后再开放。
- 内置资产路由：`app://once/ui-plugins/@once/plugin-ui-default/...` 从应用内 `node_modules` 读取；main 只传入内置白名单，路径做包含检查。打包后随 `stage.mjs` 的 `dist` 复制生效。
- 审批弹窗与 Provider Key 表单由内置 workbench 渲染，但审批路由、超时与密钥写入仍在 shell/main；workbench 只回传动作。

## 7. 启动、崩溃与恢复

1. `startHost()` 创建 supervisor，入口为 `runtime/host-entry.cjs`，env 传入 `ONCE_DESKTOP_DATA_DIR` 与 `ONCE_DESKTOP_CWD`。
2. 宿主进程创建 Host（默认 mock Provider + 官方插件，store 为 JSONL）并启动 WS；写 `<dataDir>/run/host.json`。
3. 渲染层 `bootstrap()` 拿到当前快照；`onHostState` 订阅后续变化，`initialize` 后加载会话。
4. 宿主崩溃：supervisor 广播 `restarting`（无 endpoint），按退避重启；新宿主读到同一数据目录，store 的 stale 锁接管保证可恢复；渲染层收到新 endpoint 后重连并 resume。
5. 用户关闭窗口：`before-quit` 先 `stop()` 宿主（WS 关闭并删除自己的 endpoint 文件），再退出 app。

## 8. 打包与安装（M3-03）

### 产物

| 平台 | 产物 | 结构 |
| --- | --- | --- |
| macOS | `once-<version>-<arch>.dmg` | `once.app`；`Contents/Resources/app.asar` + `app.asar.unpacked` |
| Windows | `once-<version>-setup.exe`（NSIS） | `win-unpacked/once.exe` + `resources/app.asar[.unpacked]` |

### Staging

工作区包以 symlink 存在，electron-builder 无法可靠地跟随；因此先运行 `scripts/stage.mjs`：

```text
apps/desktop/.stage/app/
├─ package.json          # name=once, main=dist/main.js, type=module
├─ dist/                 # @once/desktop 编译产物（main、host-main、client）
├─ runtime/              # host-entry.cjs、preload.cjs
├─ renderer/             # HTML/CSS
├─ plugin-docs/          # plugin-docs.json（构建时从各插件 README 汇总）
└─ node_modules/
   ├─ @once/kernel|host|protocol|platform|plugin-sdk|plugin-*   # package.json + dist
   └─ ws/                # 唯一第三方运行时依赖
```

- 依赖树是物化副本，不含 symlink；插件解析与开发态一致（`import.meta.resolve` 从 `node_modules/@once/host/dist` 向上查找）。
- `electron-builder.yml` 的 `files` 只包含上述内容；appId `com.once.harness`、productName `once`、图标 `build/icon.png`。

### asar 与解包

- `asar: true`；`asarUnpack` 包含 `dist/**`、`runtime/**`、`node_modules/**`，renderer 留在 asar。
- 打包后 `app.getAppPath()` 是 `.../app.asar` 文件；main 计算 `hostRoot = app.asar.unpacked`，utilityProcess 的入口与 cwd 都指向它。否则 `cwd` 指向普通文件会让宿主进程直接退出。
- 渲染层 `app://once` 仍使用 `app.getAppPath()`；Electron 的 asar fs 补丁让 `readFile(app.asar/renderer/...)` 与 `plugin-docs/plugin-docs.json` 正常读取，客户端 JS 命中 `app.asar.unpacked/dist/client`。

### 签名与公证（M3-04）

- macOS：`hardenedRuntime: true`、`gatekeeperAssess: false`、`notarize: true`；electron-builder 在检测到 `CSC_LINK` + `APPLE_*` 时自动签名、notarize 并 staple。
- Windows：配置 `CSC_LINK` + `CSC_KEY_PASSWORD` 后，electron-builder 对 `once.exe` 与 NSIS 安装包做 Authenticode 签名。
- 常规 CI 设置 `CSC_IDENTITY_AUTO_DISCOVERY=false` 生成 unsigned 降级产物，并用 `report:signature` 明确报告；签名发布走 `.github/workflows/release-sign.yml` 并要求 `--require-signed`。
- 证书 secrets、验证命令与降级策略见 [signing.md](../signing.md)。

### 命令

```bash
npm run package:desktop        # 只生成 .stage/app
npm run package:desktop:dir    # 当前平台的未打包目录（快速验证）
npm run package:desktop:mac    # dmg
npm run package:desktop:win    # NSIS
npm run smoke:packaged         # 运行未安装的打包产物
npm run smoke:installer        # 挂载 dmg / 静默安装 NSIS 后运行
ONCE_DESKTOP_VERSION=v0.3.0 npm run package:desktop:dir   # 注入发布版本
```

CI 在双平台 `verify` 之后执行对应平台的打包与安装冒烟；未签名构建使用 `CSC_IDENTITY_AUTO_DISCOVERY=false`。打包通过 `scripts/pack.mjs` 调用 electron-builder：过滤空字符串签名变量（CI 未配置 secret 时会以 `""` 注入，否则会被当成证书路径）并显式 `--publish never`（发布由 release workflow 负责）。tag 发布、checksum 与 draft release 见 [release.md](../release.md)。

## 9. 测试与验证

| 测试 | 覆盖 |
| --- | --- |
| `test/supervisor.test.ts` | 握手、非本机 endpoint 拒绝、崩溃重启与退避、error/超时、failed、stop 与强制终止、等待重启时 stop |
| `test/host-process.test.ts` | 真实宿主子进程：WS initialize、会话提交、JSONL 落盘、SIGKILL 重启、`session.resume`、endpoint 删除 |
| `test/security.test.ts` | 窗口选项、导航守卫、CSP/无内联脚本、渲染层无 Node、preload 最小面 |
| `test/provider-setup.test.ts` | 引导写钥匙串/占位符、兼容网关字段、已有模型保留、输入校验与 0600 权限 |
| `test/client-state.test.ts` | 事件折叠、seq 去重、工具卡回填、审批快照、diff/JSON/标题辅助 |
| `test/client-protocol.test.ts` | token query、initialize、请求/通知/服务端请求、超时、关闭、错误响应 |
| `test/client-ui.test.ts` | 内置 UI 插件白名单与未知 id 拒绝；渲染器、格式化与布局测试在 `plugins/ui-default/test` |
| `apps/desktop/scripts/smoke.mjs` | 开发态 Electron 端到端：模型下拉框非空、新建会话、echo 工具轮次、审批允许、审批拒绝后继续、第二个会话与切换、杀宿主重启、两个会话的恢复、会话/插件 DOM 校验；smoke 使用独立 userData 隔离 localStorage，宿主以 `configFiles:false` 跳过用户 `~/.once/config.json` |
| `apps/desktop/scripts/smoke-packaged.mjs` | 打包后的 `.app` / `win-unpacked`：asar 存在、完整对话与重启恢复 |
| `apps/desktop/scripts/smoke-installer.mjs` | 挂载 dmg / 静默安装 NSIS 后启动已安装应用 |
| `apps/desktop/scripts/report-signature.mjs` | codesign/stapler/spctl 或 Authenticode 签名状态；`--require-signed` 用于发布 |

`npm run verify` 末尾执行 `npm run smoke:desktop`；CI 在 verify 之后继续打包并运行安装冒烟。macOS 与 Windows 都使用隐藏窗口并禁用 GPU。

## 10. 已知限制

- 消息按纯文本展示，不做 Markdown 渲染；长输出有截断，完整内容仍可从会话事件恢复。
- 没有工作目录选择器；会话 cwd 来自宿主配置。设置界面与真实模型配置仍依赖 `~/.once/config.json`。
- 插件面板只读，不提供 enable/disable/reload 按钮；CLI 与协议已具备这些能力。
- 签名/公证流水线与验证脚本已实现，但真实证书 secrets 尚未配置；当前 CI 产物是 unsigned 降级构建，macOS 首次运行需放行，Windows SmartScreen 会提示未知发布者。
- 没有自动更新与卸载数据清理策略；自动更新属于 M4-02。
- 打包后插件的 Node 原生模块 ABI 需要插件作者按 Electron 版本构建或走 sidecar（architecture §6.3）。
- 桌面宿主与 CLI 共用数据目录时遵守单写者：桌面宿主启动失败会进入重启/失败状态，`lastError` 显示占用方。
- Phase 1 不支持第三方 UI 插件：只加载内置 `@once/plugin-ui-default`。第三方 UI 的隔离、信任、manifest 扫描与独立 origin 尚未实现；内置资产路由已具备。
