# 协议模块（`@once/protocol`）

把宿主能力暴露为 JSON-RPC 2.0 的传输无关层：连接状态、`initialize`、admin 能力、插件管理方法与后续 WS/订阅。HTTP/WebSocket/stdio 只负责收发，方法语义都在这里。

- 源码：`packages/protocol/src`
- 公开入口：`@once/protocol`
- 体量预算：≤ 800 行
- 依赖：只依赖 `@once/host`；**host / kernel 不得 import protocol**
- 状态：**M2-03 已实现**方法层与通知；WS/stdio 传输属于 M2-04，会话订阅与审批路由属于 M2-05

---

## 1. 文件地图

| 文件 | 职责 |
| --- | --- |
| `jsonrpc.ts` | JSON-RPC 2.0 信封、错误码、解析与校验 |
| `connection.ts` | 单连接状态：`initialize` 必须先调用、capabilities 保存、admin 判定 |
| `methods.ts` | `plugin.*` / `config.*` 分发与宿主错误映射 |
| `server.ts` | `createProtocolServer(host)`、`plugins.changed` 通知扇出 |
| `types.ts` | 客户端可见的结果类型（`PluginStatus`、`InitializeResult` 等） |

---

## 2. 连接与 initialize

```ts
const server = createProtocolServer(host, {
  serverName: 'once-harness',
  serverVersion: '0.0.0',
  protocolVersion: 1,
});
const connection = server.createConnection();
const response = await connection.handle({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: 1, client: { name: 'cli', capabilities: ['admin'] } },
});
```

- `initialize` 必须是第一个方法；否则返回 `not_initialized`（-32002）。
- `protocolVersion` 不匹配 → `version_mismatch`（-32012），`data` 带 `expected` / `received`，连接保持未初始化。
- 重复 `initialize` → `already_initialized`（-32003）。
- `client.capabilities` 必须为字符串数组；`admin` 决定是否允许插件管理与配置写入。
- 通知（没有 `id`）不产生响应；服务端只把它当作不需要回执的输入。

`initialize` 结果：

```ts
{
  protocolVersion: 1,
  server: { name, version },
  plugins: PluginStatus[],          // 只有状态/来源/错误，不含能力明细
  capabilities: { tools, providers, commands }, // 当前有效能力名
}
```

---

## 3. 方法

| 方法 | 参数 | 结果 / 状态 |
| --- | --- | --- |
| `initialize` | `{ protocolVersion, client? }` | `InitializeResult` |
| `plugin.list` | `{}` | `{ plugins, capabilities }` |
| `plugin.enable` | `{ id, timeoutMs? }` | `{ state, plugin, capabilities }`；需要 admin |
| `plugin.disable` | `{ id, mode?, timeoutMs?, force? }` | 同上；需要 admin |
| `plugin.reload` | `{ id, force?, timeoutMs? }` | 同上；需要 admin |
| `plugin.install` | `{ spec }` | **暂不支持**：`code: install_not_supported`（M2-06） |
| `plugin.remove` | `{ id }` | **暂不支持**：`code: remove_not_supported`（M2-06） |
| `config.get` | `{}` | `{ config }`；需要 admin（配置可能含已插值的机密） |
| `config.set` | `{ key, value }` | **暂不支持**：`code: config_write_not_supported`（M2-06） |

说明：

- `plugin.*` 直接调用宿主 `enablePlugin` / `disablePlugin` / `reloadPlugin`，因此完整继承 drain、活跃 turn 拒绝、store 特例与 `plugins.changed` 行为。
- `session.*`、`turn.*`、`tools.list`、`command.invoke` 在 M2-04/M2-05 接入；未实现前返回 `method_not_found`（-32601）。
- `config.get` 比 architecture 更保守：当前也要求 admin，避免把插件配置中的机密暴露给只读客户端。
- 参数校验失败 → `invalid_params`（-32602）；宿主生命周期错误 → `plugin_error`（-32010），`data.code` 为 `unknown_plugin` / `plugin_busy` / `store_in_use` 等。

---

## 4. 通知

`plugins.changed` 从宿主事件总线映射为 JSON-RPC 通知：

```json
{
  "jsonrpc": "2.0",
  "method": "plugins.changed",
  "params": {
    "id": "@once/plugin-tools-shell",
    "state": "unloaded",
    "lastError": "可选",
    "tools": [],
    "providers": [...],
    "commands": [...]
  }
}
```

- `createProtocolServer` 暴露 `subscribeNotifications(handler)`；M2-04 的传输层负责按连接筛选与写出。
- 通知消费者异常被吞掉，不影响宿主事件总线。
- 子代理/客户端在收到通知后调用 `plugin.list` 刷新完整状态与能力快照。

---

## 5. 错误码

| 名称 | 值 | 场景 |
| --- | ---: | --- |
| `parseError` | -32700 | 保留；当前非法 JSON 由传输层映射 |
| `invalidRequest` | -32600 | 信封结构/`jsonrpc`/`method`/`params` 非法 |
| `methodNotFound` | -32601 | 未知方法或尚未实现的方法 |
| `invalidParams` | -32602 | 参数类型/必填项错误 |
| `internalError` | -32603 | 未分类异常 |
| `notInitialized` | -32002 | 未 `initialize` 就调用其它方法 |
| `alreadyInitialized` | -32003 | 重复 `initialize` |
| `adminRequired` | -32004 | 缺 `admin` 能力 |
| `pluginError` | -32010 | 宿主生命周期错误；`data.code` 细分 |
| `unsupported` | -32011 | install/remove/config.set 暂未实现 |
| `versionMismatch` | -32012 | `protocolVersion` 不匹配 |

---

## 6. 安全边界

- 只有声明 `admin` 的客户端可以启停/重载插件、写配置、安装/删除插件；只读客户端只能 `plugin.list`。
- 协议层不执行代码、不读写安装目录；安装边界与 lockfile 在 M2-06 实现。
- 错误消息可以包含插件 id、状态与宿主错误文本，但不得包含插件配置中的机密；`config.get` 因此要求 admin。
- 传输层（M2-04）负责 token、Origin、单写者与 `host.json`；协议层不假设连接来源可信。

---

## 7. 测试

`packages/protocol/test/protocol.test.ts`：

| 覆盖 |
| --- |
| `initialize` 成功结果、版本/服务端信息、插件与能力快照 |
| 未初始化拦截、版本不匹配、重复初始化 |
| admin 门禁：`plugin.list` 可用，插件管理被拒绝 |
| `plugin.disable` / `enable` / `reload` 与未知插件错误 |
| install/remove/config.set 的结构化未支持错误、config.get |
| `plugins.changed` 通知内容 |
| 非法信封、未知方法、客户端通知不产生响应 |

双平台 CI 执行；协议层不依赖平台能力。
