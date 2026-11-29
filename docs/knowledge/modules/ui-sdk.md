# `@once/ui-sdk`：桌面 UI 插件契约

浏览器侧 UI 插件唯一需要依赖的包。它只包含类型与渲染器接口，**不导入 Node、Electron、宿主或桌面实现**。

- 源码：`packages/ui-sdk/`
- 依赖：无
- 使用方：`apps/desktop/src/client`（shell）与 `plugins/ui-default`（workbench）
- 契约来源：[architecture.md §5.9](../../architecture.md#59-客户端-ui-插件平面phase-1仅内置-workbench)

## 1. 导出

| 名称 | 作用 |
| --- | --- |
| `UiState` | shell 提供给 workbench 的只读快照：连接状态、会话、插件、审批、模型目录、文档、setup |
| `UiSessionView` | 会话视图；`messages` 保序，`timeline` 是派生便捷视图 |
| `UiActions` | `createSession` / `selectSession` / `submitTurn` / `cancelTurn` / 模型与 setup / 审批决定 |
| `UiHost` | `getState()` + `actions` |
| `UiWorkbench` / `UiWorkbenchModule` | workbench 的 `id`、`render`、`mount`、`dispose` |
| `UiRendererRegistry` / `UiEntryRenderer` | 按 entry kind 注册渲染器的接口；实现由 workbench 提供 |
| `ClientStatus` | `window.__onceStatus` 的 smoke 快照形状 |

本包是**类型-only 契约**：`dist/index.js` 只保留 `export {}`/类型擦除后的空模块，插件不应在浏览器运行时 import 裸包名。默认 workbench 的 `EntryRendererRegistry` 实现位于 `plugins/ui-default/src/registry.ts`。

## 2. 形状约定

- `UiState.session.messages` 是原始消息与块顺序；渲染器需要精确块顺序时必须用它，不能只看 `timeline`。
- `UiState.host` 不包含 endpoint token；UI 插件拿不到宿主凭据。
- 所有数组为 `readonly`；workbench 不应修改快照。
- 结构类型与桌面 `client/types.ts` 的协议形状对齐；桌面负责把自身状态赋给 `UiState`。

## 3. 渲染器注册表接口

```ts
interface UiRendererRegistry {
  register(kind: string, render: UiEntryRenderer, priority?: number): () => void;
  render(entry: UiTimelineEntry, ctx: UiRenderContext): HTMLElement | undefined;
}
```

- 同一 kind 按 priority 降序尝试；
- 渲染器抛错或返回空会继续下一个；
- 全部失败时由 workbench 使用通用回退；
- 实现见 `plugins/ui-default/src/registry.ts`。

## 4. 版本与边界

- Phase 1 不冻结对外 UI API；`harness.ui.apiVersion` 在 M5-04 引入。
- SDK 不提供协议客户端、WebSocket、Node 文件系统或 Electron 能力。
- 第三方 UI 插件必须通过独立 origin/独立文档与序列化桥接入，不能直接在主页面 import（同上下文等于完全信任）。

## 5. 测试

本包是类型-only，没有独立运行时测试；渲染器实现与测试在 `plugins/ui-default/test/registry.test.ts`。
