# `@once/plugin-ui-default`

## 用途

桌面默认 workbench：拥有窗口内的布局、侧栏、对话消息、工具卡、审批弹窗、模型选择、Provider 配置界面，以及插件 README / 插件设置页。它是 **客户端 UI 插件**，由桌面 UI host 通过 `@once/ui-sdk` 契约装载，不进入宿主进程，也不注册任何内核 tool/provider/store/hook。

Phase 1 只允许桌面内置白名单加载本包；不扫描用户目录，不加载第三方 UI 代码。

## 配置

本包没有宿主运行时配置，也不出现在 `once plugin ...` 的宿主插件列表中。桌面通过 `harness.ui` 清单读取入口与静态资源：

```json
{
  "harness": {
    "ui": {
      "apiVersion": 1,
      "entry": "./dist/index.js",
      "template": "./dist/template.html",
      "style": "./dist/style.css"
    }
  }
}
```

构建后 `dist/` 包含 `index.js`、`template.html` 与 `style.css`；桌面 `app://once/ui-plugins/@once/plugin-ui-default/...` 路由从应用内 `node_modules` 提供这些文件。

## 注册能力

- 通过 `mount(root, host)` 接管 `#root`，渲染 `renderer` 模板。
- 使用 `@once/ui-sdk` 的 `EntryRendererRegistry` 注册 `user` / `assistant` / `tool` 默认渲染器。
- 只消费 `UiState`、调用 `UiActions`；审批请求与 Provider 密钥写入仍由桌面 shell/main 负责。
- 导出 `format`、`layout`、`markdown` 纯辅助函数，便于测试与后续内置变体复用。

## 权限与风险

- 运行在 Electron renderer 的页面上下文，拥有与主界面相同的 DOM 权限；Phase 1 只接受内置、随发行版打包的版本。
- 不直接接触 WebSocket token、协议客户端、Node 或 Electron；同页面第三方代码仍可通过 `window.once` 获得更高权限，因此第三方 UI 插件必须先完成独立 origin/独立文档隔离。
- 模板与样式由本地 `app://once` 提供；不加载远程脚本或内联脚本，CSP 保持 `script-src 'self'`。
- 渲染模型输出时只使用 `textContent`，不使用 `innerHTML`；静态门禁会扫描本包。
