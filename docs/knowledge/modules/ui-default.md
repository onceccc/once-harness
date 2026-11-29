# `@once/plugin-ui-default`：默认桌面 workbench

桌面默认布局与渲染插件。它**不是宿主运行时插件**：不注册 tool/provider/store/hook，不进入 `utilityProcess`；由桌面 UI host 通过 `@once/ui-sdk` 装载到 renderer。

- 源码：`plugins/ui-default/`
- 依赖：`@once/ui-sdk`
- 清单：`harness.ui.apiVersion = 1`、`entry`、`template`、`style`
- 契约来源：[architecture.md §5.9](../../architecture.md#59-客户端-ui-插件平面phase-1仅内置-workbench)
- 维护说明：[ui-host.md](../ui-host.md)

## 1. 产物

```text
plugins/ui-default/
├─ src/index.ts          # mount/render、事件绑定、默认渲染器
├─ src/registry.ts       # EntryRendererRegistry（优先级/回退/注销）
├─ src/format.ts         # 时间、标题、JSON、diff、插件说明
├─ src/layout.ts         # 侧栏宽度约束、localStorage、拖动
├─ src/markdown.ts       # 极简 Markdown → DOM（textContent）
├─ assets/template.html  # 构建复制到 dist/
├─ assets/style.css      # 构建复制到 dist/
└─ dist/                 # index.js + template.html + style.css
```

## 2. 装载

1. 桌面 `BUILTIN_UI_PLUGINS` 白名单只包含 `@once/plugin-ui-default`。
2. `loadBuiltinWorkbench()` 动态 import `/ui-plugins/@once/plugin-ui-default/dist/index.js`。
3. `app-protocol` 从应用内 `node_modules/@once/plugin-ui-default` 提供该路径（Phase 1 不扫描 `<dataDir>`）。
4. `mount(root, host)`：
   - 注入同源 `style.css`；
   - `fetch(new URL('./template.html', import.meta.url))`，用 `DOMParser` 解析并 `importNode`；
   - 绑定事件、恢复侧栏宽度、首次渲染 `UiState`。

## 3. 渲染能力

- 注册 `user` / `assistant` / `tool` 默认渲染器；`EntryRendererRegistry` 支持优先级与异常回退。
- 侧栏（会话 / 插件）、对话区、模型下拉框、Provider 引导、审批弹窗、插件 README 都由本插件渲染。
- 审批与密钥写入仍在 shell/main；插件只调用 `UiActions` 回传用户动作。
- 模型输出、工具参数/结果与 diff 只写 `textContent`；静态门禁扫描本包禁止 `innerHTML`、`eval`、`new Function`、`node:`、`electron`、`process.`、`window.once`。

## 4. 权限与风险

- 运行在 Electron renderer 页面上下文，拥有与主界面相同的 DOM 权限。
- Phase 1 只接受随发行版打包的内置版本；第三方 UI 插件必须先完成独立 origin/独立文档与序列化桥。
- 同页面代码仍可通过 `window.once` 获得更高权限，因此不能把“插件 API 只读”当作安全边界。

## 5. 测试

| 测试 | 覆盖 |
| --- | --- |
| `test/module.test.ts` | 稳定 `id`、`mount` 入口、纯辅助导出 |
| `test/registry.test.ts` | 渲染器优先级、异常回退、注销 |
| `test/format.test.ts` | 时间、标题、JSON、diff、状态、插件说明 |
| `test/layout.test.ts` | 侧栏宽度夹取与尺寸解析 |
