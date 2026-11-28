# 协议模块（`@once/protocol`）

把宿主能力暴露为 JSON-RPC 2.0 的传输无关层：连接状态、`initialize`、admin 能力、插件管理方法与后续 WS/订阅。HTTP/WebSocket/stdio 只负责收发，方法语义都在这里。

- 源码：`packages/protocol/src`
- 公开入口：`@once/protocol`
- 体量预算：≤ 1400 行（当前 1016 行）
- 依赖：只依赖 `@once/host` 与 `ws`；**host / kernel 不得 import protocol**
- 状态：**M2-03 / M2-04 已实现**：方法层、通知、WebSocket 守护进程与客户端；会话订阅与审批路由属于 M2-05

---

## 1. 文件地图

| 文件 | 职责 |
| --- | --- |
| `jsonrpc.ts` | JSON-RPC 2.0 信封、错误码、解析与校验 |
| `connection.ts` | 单连接状态：`initialize` 必须先调用、capabilities 保存、admin 判定 |
| `methods.ts` | `plugin.*` / `config.*` 分发与宿主错误映射 |
| `server.ts` | `createProtocolServer(host)`、`plugins.changed` 通知扇出 |
| `endpoint.ts` | `host.json`（0600）读写、陈旧 pid 检测、单写者保护 |
| `ws.ts` | WebSocket 守护进程：127.0.0.1、token、Origin、连接管理 |
| `client.ts` | WebSocket 客户端：连接、initialize、请求/响应与通知订阅 |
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

## 5. WebSocket 传输（M2-04）

```ts
const server = await createWsServer({
  host,
  dataDir: host.config.dataDir,
  port: 0,                 // 0 = 随机端口
  serverVersion: '0.0.0',
});
// server.url / server.token / server.endpointPath

const client = await ProtocolClient.connect(server.url, {
  token: server.token,
  client: { name: 'once-cli', capabilities: ['admin'] },
});
client.initialized;        // connect 已完成 initialize
await client.request('plugin.list', {});
client.onNotification((message) => { /* plugins.changed */ });
await client.close();
```

- 默认只监听 `127.0.0.1`，端口 0；支持显式 `port` / `hostname`（不建议对外）。
- endpoint 写入 `<dataDir>/run/host.json`，内容 `{ url, token, pid, startedAt }`，文件权限 0600；关闭时只删除 token 匹配的文件。
- 启动前读取 endpoint：同 pid + 不同 token，或不同 pid 仍存活 → `EndpointInUseError`；陈旧 pid 自动接管。
- token：32 字节随机 base64url；支持 `Authorization: Bearer`、`X-Once-Token` 或 `?token=`（浏览器）。
- Origin：允许无 Origin（Node 客户端）、`http(s)://localhost` / `127.0.0.1` / `::1`、`file:`、`app://once`、`null`，以及显式 `allowedOrigins`；其它在握手阶段拒绝。
- 每个 socket 一个 `ProtocolConnection`；只有已 initialize 的连接会收到 `plugins.changed` 通知。
- `close()` 先停通知订阅与协议服务，终止连接，关闭 WS 服务，再删除自己的 endpoint。
- 单写者：WS endpoint 锁与 store 的 JSONL 写锁共同保证同一数据目录只有一个宿主；WS 层负责在启动阶段尽早拒绝。

---

## 6. 错误码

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

## 7. 安全边界

- 只有声明 `admin` 的客户端可以启停/重载插件、写配置、安装/删除插件；只读客户端只能 `plugin.list`。
- 协议层不执行代码、不读写安装目录；安装边界与 lockfile 在 M2-06 实现。
- 错误消息可以包含插件 id、状态与宿主错误文本，但不得包含插件配置中的机密；`config.get` 因此要求 admin。
- WS 握手校验随机 token 与 Origin；token 只存在于内存、启动输出与 0600 的 endpoint 文件，不写入会话日志。
- 协议层不假设连接来源可信；未来对外监听必须经过显式安全评审。

---

## 8. 测试

`packages/protocol/test/protocol.test.ts`（方法层）：

| 覆盖 |
| --- |
| `initialize` 成功结果、版本/服务端信息、插件与能力快照 |
| 未初始化拦截、版本不匹配、重复初始化 |
| admin 门禁：`plugin.list` 可用，插件管理被拒绝 |
| `plugin.disable` / `enable` / `reload` 与未知插件错误 |
| install/remove/config.set 的结构化未支持错误、config.get |
| `plugins.changed` 通知内容 |
| 非法信封、未知方法、客户端通知不产生响应 |

`packages/protocol/test/transport.test.ts`（WS 与 endpoint）：

| 覆盖 |
| --- |
| endpoint 写入/读取、0600 权限、关闭后删除 |
| 客户端 initialize 后调用 `plugin.*` |
| 错误/缺失 token 拒绝 |
| 本机 Origin 允许、外部 Origin 拒绝 |
| `plugins.changed` 推送 |
| 同一数据目录第二个宿主被拒绝 |

CLI `serve` / `attach` 由 `apps/cli/test/args.test.ts` 覆盖参数解析，并在本地做过真实子进程冒烟。双平台 CI 执行全部测试。
