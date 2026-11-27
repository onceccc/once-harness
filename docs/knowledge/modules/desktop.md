# 模块：desktop

路径：`apps/desktop`
定位：桌面界面层。只负责展示与交互，不含 Agent 逻辑。

---

## 1. 架构决策：本地 HTTP + SSE，而非 Electron IPC

需求文档原本写的是「Electron utilityProcess + IPC」。实现时改成了**本地 HTTP 服务 + SSE 事件流**，理由如下：

| 维度 | Electron IPC | 本地 HTTP + SSE |
|---|---|---|
| 可验证性 | 必须 Electron 二进制可用 | 任意浏览器即可验证 |
| 原生依赖 | 强依赖 | 无（Electron 只是可选的壳） |
| 复用 | 仅 Electron | CLI、浏览器、Electron 共用同一份界面 |
| 调试 | 需 DevTools 与主进程日志 | curl 即可复现问题 |
| 部署 | 单包 | 需起本地端口 |

代价是多了端口占用与本地网络回环。考虑到 M3 阶段最大的风险是「Electron 装不上导致整块工作无法验证」，这个代价是值得的。

**结论**：Electron 退化为薄壳（`src/electron-main.cjs`），只做「拉起 server + 开窗口」。

---

## 2. 文件职责

| 文件 | 职责 |
|---|---|
| `src/server.ts` | HTTP 服务、SSE 广播、审批挂起、把 Agent 组件装配起来 |
| `src/electron-main.cjs` | Electron 薄壳：启动后端、等待就绪、开窗口、退出时清理 |
| `renderer/index.html` | 三栏布局骨架 |
| `renderer/app.js` | 事件流渲染、文件树、Monaco 加载、审批交互 |
| `renderer/styles.css` | 暗色主题 |

---

## 3. HTTP 契约

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/` | 界面入口 |
| GET | `/events` | SSE 事件流（`HarnessEvent` 原样 + `approval.request` + `turn.idle`） |
| GET | `/api/state` | 会话 ID、cwd、shell、provider、工具列表、历史消息 |
| GET | `/api/tree` | 工作目录文件列表（最多 500 条） |
| GET | `/api/file?path=` | 读取文件内容（限制在 cwd 内） |
| POST | `/api/turn` | 提交任务 `{ text }`，返回 202，实际执行在后台 |
| POST | `/api/approve` | 审批回复 `{ callId, allowed }` |
| POST | `/api/abort` | 中断当前轮；无任务时返回 409 |
| POST | `/api/context` | 上报编辑器上下文 `{ activeFile, selection, diagnostics }`，下一轮注入系统提示词 |

### 3.1 诊断回流的完整链路

```
Monaco 内置 TS 语言服务产出 markers
  -> onDidChangeMarkers / onDidChangeCursorSelection（防抖 400ms）
  -> POST /api/context
  -> server 存 editorContext（不落盘）
  -> 提交 turn 时传给 runTurn({ editor })
  -> ContextManager.build(session, editor) 拼进 system 末尾
  -> 模型直接看到「错误 第 N 行: xxx」
```

**为什么诊断不落盘**：它是「此刻编辑器里是什么」的快照，回放时没有意义；
写进事件日志还会让同一轮在不同时间回放得到不同 prompt，破坏确定性。

**为什么诊断不进消息历史**：光标移动会高频改变诊断内容，进入历史会造成两个问题——
历史被无意义内容撑爆，以及压缩时无法判断哪条诊断还有效。

**事件流复用 `HarnessEvent`**，不新增并行协议。这是事件溯源设计的直接收益：同一份事件同时喂给终端、浏览器、未来的 IDE。

额外的两个非内核事件：
- `approval.request`：内核不知道「怎么问人」，由 UI 层承载，因此不属于 `HarnessEvent`。
- `turn.idle`：告知前端一轮已彻底结束（`turn.finished` 之后才可能发生资源清理）。

---

## 4. 审批机制

```
工具调用 -> policy 返回 ask
  -> approver.request()
      -> 生成 callId 挂入 pendingApprovals
      -> SSE 广播 approval.request
      -> 等待 POST /api/approve
      -> 5 分钟无响应自动拒绝
  -> 写入 tool.decided 事件
```

**超时自动拒绝**而非自动允许：无人值守时宁可不做，也不要静默执行写操作。

`callId` 用工具调用 ID（`call1_xxx`），不用自增序号——序号在多轮并发时可能冲突。

---

## 5. 坑位清单

| 坑 | 触发条件 | 后果 | 规避 |
|---|---|---|---|
| **中断打不断审批** | 工具停在「等待用户确认」，此时点中断 | 审批 Promise 挂到 5 分钟超时才结束，用户以为中断失效 | `/api/abort` 必须主动把挂起审批结算为拒绝并广播 `approval.cancelled` |
| 审批 ID 取错 | 从事件流里随意抓 `callId` | 拿到的可能是 `tool.decided` 的 ID，POST 后返回「已失效」 | 必须从 `approval.request` 那一行提取 |
| Monaco 容器被清空 | 对包含 DiffEditor 的容器执行 `innerHTML = ''` | 编辑器 DOM 被拆掉，之后无法渲染 | Diff 容器与 fallback 容器分开且不重建 |
| 界面卡住无反馈 | 工具长时间运行 | 用户以为死机 | 工具卡片显示「执行中…」，`turn.idle` 才恢复输入 |
| Monaco 离线不可用 | 无外网 | 编辑器区域空白 | 已实现降级：加载失败自动切换为 textarea |
| 路径越界 | 请求 `/api/file?path=../../etc/passwd` | 读到工作目录外文件 | 服务端 `startsWith(cwd)` 校验 |
| 事件流断连 | 浏览器休眠或网络抖动 | 后续事件丢失 | `EventSource` 会自动重连，但断连期间的事件不会补发（已知限制） |
| 渲染层 XSS | 模型输出含 `<>` | 注入脚本 | 所有模型输出用 `textContent` 或 `esc()` 转义 |
| 并发提交 | 用户连点发送 | 消息序列错乱 | 服务端 `running` 标志返回 409，前端禁用按钮 |

---

## 6. 验证方式

```bash
# 自动化端到端（CI 双平台也在跑这一步）
npm run verify:desktop

# 启动（浏览器访问 http://127.0.0.1:4317）
npx tsx apps/desktop/src/server.ts --cwd . --port 4317

# 接口
curl -s http://127.0.0.1:4317/api/state
curl -s http://127.0.0.1:4317/api/tree

# 事件流 + 提交（另开终端）
curl -sN http://127.0.0.1:4317/events
curl -s -X POST http://127.0.0.1:4317/api/turn \
  -H 'content-type: application/json' -d '{"text":"演示"}'

# 审批（callId 需从 approval.request 事件中提取）
curl -s -X POST http://127.0.0.1:4317/api/approve \
  -H 'content-type: application/json' -d '{"callId":"<id>","allowed":true}'

# Electron 壳
npm run electron --workspace @once-harness/desktop
```

---

## 7. 未完成 / 未验证

| 项 | 状态 |
|---|---|
| Monaco 编辑器 | 依赖 CDN，未在无网环境验证降级路径 |
| Diff 审批视图 | 已实现（`createDiffEditor`），无 Monaco 时降级为文本 diff |
| 文件树目录折叠 | 已实现（可展开/折叠，刷新后尽量保留展开状态） |
| `/api/abort` | 已实现，含空闲校验与挂起审批结算 |
| 服务端事件流增量 | 未实现：刷新页面会丢失进行中的流式内容 |
| 界面视觉走查 | **未做**：Monaco、Diff、文件树只有代码，未逐项确认渲染效果 |
| Electron 在 Windows | **未验证** |
| Windows | **未验证** |

---

## 8. Electron 二进制安装（重要）

`npm install` 时 Electron 的 postinstall 会被 npm 的 `allow-scripts` 策略拦截，**二进制不会下载**。
症状：`node_modules/electron/dist` 为空、`path.txt` 缺失，`npx electron` 直接报错。

手工补齐：

```bash
# 国内网络建议加镜像
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js
npx electron --version   # 应输出 v45.x
```

已实测：v45.5.0 可正常启动，`npx electron apps/desktop` 会拉起后端并开窗（5 个进程，后端端口返回 200）。

---

## 9. 构建与打包

### 9.1 为什么需要构建步骤

Electron 主进程不能直接执行 TypeScript；打包产物里也不能依赖 `tsx` 与 tsconfig paths。

`npm run build`（`scripts/build.mjs`）用 esbuild 做三件事：

1. `apps/desktop/src/server.ts` → `apps/desktop/dist/server.mjs`（约 74 KB 单文件）
2. `apps/cli/src/main.ts` → `apps/cli/dist/main.mjs`
3. 复制 `renderer/` 静态资源到 `dist/renderer/`

esbuild 会把 `@once-harness/*` 这些 workspace 包**全部内联**，因此产物不依赖 node_modules 结构。
Node 内置模块保留为 external。

### 9.2 Electron 如何找到产物

`electron-main.cjs` 的 `resolveBackend()`：

| 条件 | 行为 |
|---|---|
| 存在 `dist/server.mjs` | 用 `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 启动 |
| 不存在 | 回退 `node_modules/.bin/tsx` 跑 TS 源码（开发模式） |

**为什么用 `ELECTRON_RUN_AS_NODE`**：打包后用户机器上不一定有 `node`，
而 Electron 自带的二进制可以通过该环境变量以纯 Node 模式执行脚本，避免额外依赖。

### 9.3 打包配置

`package.json` 的 `build` 字段：

- `files` 只收 `apps/desktop/dist/**`、`electron-main.cjs`、`package.json`
- `extraMetadata.main` 指向 `electron-main.cjs`（因为根 package.json 原本没有 main）
- macOS target 为 `dir`，Windows target 为 `nsis`
- `mac.icon` / `win.icon` 指向 `apps/desktop/build/icon.{icns,ico}`
- `win.artifactName` 固定为 `${productName}-${version}-setup.${ext}`，便于产物检查断言
- **不配置签名**（无证书）

**Windows 为什么用 NSIS 而不是 portable**：portable exe 是自解压包，没有安装/卸载流程、
不创建快捷方式、不会注册到「应用和程序」，用户删除时只能手动找目录。
NSIS 提供标准安装体验（`oneClick: false` + `allowToChangeInstallationDirectory: true`，允许选目录）。

Side benefit：portable 的自解压打包比 NSIS 慢——实测 Windows job 从 4m8s 降到 2m44s。

### 9.3.1 应用图标

源文件是 `apps/desktop/build/icon.svg`（终端提示符 + 光标块，几何图形，16px 下仍可辨认）。

```bash
npm run make:icons      # 生成 icon.icns 与 icon.ico
```

生成脚本 `scripts/make-icons.mjs` 依赖 macOS 自带工具链：

| 步骤 | 工具 |
|---|---|
| SVG → 1024 PNG | `qlmanage -t -s 1024` |
| 缩放到各档尺寸 | `sips -z` |
| 打 icns | `iconutil -c icns` |
| 打 ico | 脚本内手工拼 ICO 容器（Vista+ 允许内嵌 PNG，无需 BMP 编码） |

**`.icns` 与 `.ico` 必须提交进仓库**：Windows 打包机无法运行这套工具链，只能读取已生成的文件。
修改 `icon.svg` 后要在 macOS 上重新生成并一并提交，否则 Windows 产物仍是旧图。

图标丢失是静默失败——`electron-builder` 不会因此报错，只会在 Dock/任务栏上显示默认 Electron 图标，
不实际安装看不出来。因此 `check-package.mjs` 会显式断言 `Contents/Resources/icon.icns` 存在。

产物：`release/mac/once-harness.app`，`app.asar` 约 106 KB。
实测启动后 `http://127.0.0.1:4317/api/state` 返回 200。

CI 的两个 job 都会依次执行「构建 → 构建产物可运行 → 打包 → 产物检查」，
因此**每次推送都会验证产物能打出来**，而不是等到发版才发现构建链路断了。
macOS 产出 `.app`（目录名随架构变化，arm64 runner 上是 `mac-arm64`），Windows 产出 `win-unpacked/`。

打包时需带 Electron 镜像，否则会从 GitHub 下载超时：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npx electron-builder --mac --dir
```

### 9.4 发布

`.github/workflows/release.yml` 在推送 `v*` tag 时触发：

1. 双平台各自构建安装包（`--publish never`，避免隐式发布）
2. `upload-artifact` 汇总产物
3. `publish` job 用 runner 预装的 `gh release create --draft` 创建草稿 release

实测 `v0.1.0`：macOS 42s / Windows 2m13s / publish 13s。
产物：`once-harness-0.1.0-arm64.dmg`（115 MB）、`once-harness-0.1.0-setup.exe`（115 MB）。

重复打同一个 tag 前必须先删掉旧 release 与 tag，否则 `gh release create` 会因同名 release 已存在而失败：
`gh release delete <tag> --yes && git push origin --delete <tag> && git tag -d <tag>`。

**默认生成 draft 而非正式 release**：未签名的安装包在他人机器上会被系统拦截，
先让人确认再手动发布，避免用户下载到打不开的包。

日常推送走 `ci.yml`（不打包发布），只有 tag 才触发 `release.yml`，把 CI 分钟数花在必要的地方。

### 9.5 待完成

| 项 | 说明 |
|---|---|
| 代码签名与公证 | 需 Apple Developer 证书 / Windows Authenticode；未签名包在他人机器上会被系统拦截 |
| 自动更新 | 需 `electron-updater` + 稳定更新源；release 目前是 draft，没有可轮询的正式版本 |

**CI 中必须加 `--publish never`**：electron-builder 检测到 CI 环境会自动尝试发布，
缺少 `GH_TOKEN` 时整个步骤失败——即使 dmg 已经构建成功。这个陷阱排查过一次，
错误信息是 `GitHub Personal Access Token is not set`，很容易误判为「打包失败」。
