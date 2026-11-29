# 桌面 UI host 与内置 workbench（Phase 1）

本文说明桌面渲染层如何从「单体 DOM 客户端」演进为 **UI shell + workbench 插件**。契约来源是 [architecture.md §5.9](../architecture.md#59-客户端-ui-插件平面phase-1仅内置-workbench)；这里只讲实现与维护。

> Phase 1 明确不加载第三方 UI 插件。只允许内置白名单 `@once/plugin-ui-default`。
>
> 包边界：契约在 `@once/ui-sdk`，默认实现在 `plugins/ui-default`，桌面只保留 shell、白名单与 `app://once/ui-plugins` 资产路由。

---

## 1. 分层

```text
Electron main（启动器）
  ├─ app://once：renderer/、dist/client/、plugin-docs，以及 /ui-plugins/<id>/...
  └─ renderer：index.html（#root + CSP + app.js）
       └─ UI shell（client/app.ts）
            ├─ 协议连接 / initialize / 会话订阅
            ├─ 事件折叠 / 审批路由 / Provider 引导动作
            └─ UiHost：只读 UiState + UiActions
                 └─ @once/plugin-ui-default（plugins/ui-default）
                      ├─ 从 /ui-plugins/@once/plugin-ui-default/dist/ 拉模板与样式
                      ├─ 拥有窗口内全部布局与 DOM
                      └─ 渲染器注册表（entry kind → renderer）
```

| 包 | 职责 |
| --- | --- |
| `@once/ui-sdk`（`packages/ui-sdk`） | `UiHost`/`UiState`/`UiActions`/`UiWorkbench` 契约与 `UiRendererRegistry` 接口；浏览器侧类型契约，无运行时依赖 |
| `@once/plugin-ui-default`（`plugins/ui-default`） | 默认 workbench、模板、样式、消息/工具渲染、`EntryRendererRegistry` 实现与格式化辅助 |
| `@once/desktop` | shell、内置白名单、`app://once/ui-plugins` 资产路由、preload 与宿主监管 |

规则：

- shell **不查询、不修改布局 DOM**；它只调用 `workbench.render(snapshot)`。
- workbench **不接触协议、WebSocket token、Node 或 Electron**；只通过 `UiHost` 读取快照、调用动作。
- 审批与 Provider 密钥写入仍由 shell/main 负责；workbench 只渲染表单并回传用户动作。

## 2. 启动顺序

1. `renderer/index.html` 加载 `/client/app.js`，页面只有 `#root`。
2. `app.ts` 调用 `loadBuiltinWorkbench()`，从白名单动态 import `/ui-plugins/@once/plugin-ui-default/dist/index.js`。
3. `app-protocol` 从应用内 `node_modules/@once/plugin-ui-default` 提供该资产；main 只传入内置白名单，不扫描用户目录。
4. workbench `mount(root, host)`：
   - `fetch(new URL('./template.html', import.meta.url))`；
   - 注入 `./style.css` 的 `<link>`（同源 `app://once`）；
   - 用 `DOMParser` 解析后 `importNode` 到 `#root`（不使用 `innerHTML`）；
   - 绑定事件、恢复侧栏宽度、首次渲染。
5. `app.ts` 调用 shell `start()`：读取 preload bootstrap、连接宿主、拉会话与模型。
6. 之后每次状态变化由 shell 合并成 `UiState`，在 `requestAnimationFrame` 中调用 `workbench.render(state)`。

失败行为：

- workbench 或模板加载失败：`#root` 显示纯文本错误，shell 仍启动并连接宿主。
- 没有 workbench 时收到审批请求：直接返回 `{ allowed: false, reason: '界面未加载' }`，避免悬挂到宿主超时。

## 3. 契约

### `UiState`

只读快照，关键字段：

- `connected` / `connecting` / `host` / `protocolVersion`；
- `session`：`UiSessionView`，包含**保序的 `messages`** 与派生 `timeline`；
- `sessions` / `plugins` / `approval` / `banner`；
- `modelCatalog` / `defaultModel` / `selectedModel`；
- `setup` / `docs` / `settings` / `sidebarTab`。

`settings` 是插件设置页快照（`openId` / `loaded` / `saving` / `values` / `error`）。插件列表只包含构建期目录里**有 README** 的插件，并带上 `package.json` `harness.config` 声明的字段；`config` 非空的插件行显示设置按钮。

`timeline` 是为默认渲染器准备的便捷视图；自定义渲染器需要原始块顺序时应使用 `session.messages`，不要把 `timeline` 当成唯一数据源。

### `UiActions`

`createSession`、`selectSession`、`submitTurn`、`cancelTurn`、`setSidebarTab`、`openPluginDoc`、`closeDocs`、`openPluginSettings`、`closePluginSettings`、`savePluginSettings`、`changeModel`、`openSetup`、`closeSetup`、`saveSetup`、`decide`。

- `submitTurn`、`saveSetup` 与 `savePluginSettings` 返回是否成功；workbench 据此清空输入或保留表单。
- 表单校验（空 Key、Base URL、模型名）在 shell，workbench 只提交原始值。
- 插件设置：workbench 按字段类型收集值后交给 shell；shell 通过 preload IPC 调 main。main 只接受构建目录中登记的插件与字段，按类型校验后合并写入 `~/.once/config.json`，再重启宿主生效；空字符串表示删除该键。
- 插件说明与设置互斥：打开设置会关闭 README，按 Esc 关闭当前主区域视图。

### `UiWorkbench`

```ts
interface UiWorkbench {
  id: string;
  render(state: UiState): void;
  dispose?(): void;
}
```

### 渲染器注册表

`@once/ui-sdk` 定义 `UiRendererRegistry` 接口；默认 workbench 实现 `EntryRendererRegistry`：

- `register(kind, render, priority)` 返回注销函数；
- 同一 kind 按 priority 降序尝试；渲染器抛错或返回空会继续下一个；
- 全部失败时默认 workbench 使用通用 JSON 回退。
- 实现放在 `plugins/ui-default/src/registry.ts`，避免浏览器端解析裸包名 `@once/ui-sdk`；契约包保持类型-only。

Phase 1 默认注册 `user` / `assistant` / `tool` 三种渲染器。后续内置渲染变体或隔离后的第三方渲染器可以从这里接入。

## 4. 信任模型

同上下文 UI 代码拥有页面全部权限：可读 DOM（全部对话）、可调用 `window.once.bootstrap()` 取 endpoint token、可自声明 `admin`/`approval`。因此：

- **Phase 1 只加载内置 workbench**；白名单在 `apps/desktop/src/client/ui/registry.ts`，资产根在 `apps/desktop/src/launcher/builtin-ui-plugins.ts`。
- 不扫描 `<dataDir>/plugins`，不根据用户安装的 `harness.ui` 动态加载。
- 第三方 UI 插件必须使用独立 origin / 独立文档 + 序列化桥，不能直接 import 进主页面。

## 5. 文件与测试

| 文件 | 作用 |
| --- | --- |
| `packages/ui-sdk/src/api.ts` | UI 契约：只读视图模型、动作、workbench 与 `UiRendererRegistry` 接口 |
| `plugins/ui-default/src/index.ts` | 默认 workbench：模板装载、布局、渲染、事件 |
| `plugins/ui-default/src/registry.ts` | `EntryRendererRegistry`：优先级、异常回退、注销 |
| `plugins/ui-default/src/format.ts` | 时间、标题、JSON、diff、插件说明等展示辅助 |
| `plugins/ui-default/src/layout.ts` | 侧栏宽度约束、localStorage、指针/键盘拖动 |
| `plugins/ui-default/src/markdown.ts` | 极简 Markdown → DOM，只写 `textContent` |
| `plugins/ui-default/assets/template.html` | 默认 workbench 布局模板（构建复制到 `dist/`） |
| `plugins/ui-default/assets/style.css` | 默认 workbench 样式（构建复制到 `dist/`） |
| `apps/desktop/src/client/app.ts` | UI shell：连接、折叠、审批路由、动作、插件目录与设置页状态 |
| `apps/desktop/src/settings/plugin-settings.ts` | 插件设置：读取构建目录、按字段类型校验、合并写入用户配置 |
| `scripts/build-plugin-docs.mjs` | 构建 `{ docs, plugins }`：汇总 README 与 `harness.config`，跳过无 README 插件 |
| `apps/desktop/runtime/preload.cjs` | 渲染层特权桥：bootstrap、Provider 引导、插件配置读写、宿主状态 |
| `apps/desktop/src/client/ui/registry.ts` | 内置 UI 插件白名单与动态加载器 |
| `apps/desktop/src/launcher/builtin-ui-plugins.ts` | 内置 UI 插件资产根（`node_modules/@once/plugin-ui-default`） |
| `apps/desktop/src/launcher/app-protocol.ts` | `app://once` 路由，含 `/ui-plugins/<id>/...` |
| `apps/desktop/renderer/index.html` | 空启动器：`#root` + CSP + 启动脚本 |
| `plugins/ui-default/test/registry.test.ts` | 渲染器优先级/回退/注销 |
| `plugins/ui-default/test/*.test.ts` | 插件入口、格式化与布局辅助 |
| `apps/desktop/test/client-ui.test.ts` | 内置白名单与未知 id 拒绝 |

验证命令：

```bash
npm run build -w @once/ui-sdk -w @once/plugin-ui-default
npm run build -w @once/desktop
node --test apps/desktop/test/*.test.ts
node --test plugins/ui-default/test/*.test.ts
npm run smoke:desktop
npm run smoke:packaged
node scripts/check-kernel.mjs
```

## 6. Phase 2 前置条件

开放第三方 UI 前必须先完成：

1. UI 插件清单（`harness.ui.apiVersion`、entry、slots/contributions）；
2. `app://once` 的插件资产路由与 `realpath` 路径校验；
3. 独立 origin 或独立文档的隔离与序列化桥；
4. 审批、Provider 密钥界面的受信任/隔离策略；
5. UI 插件一致性测试与「坏插件不 brick」冒烟。

在这些条件满足前，本文的 Phase 1 限制不要放宽。
