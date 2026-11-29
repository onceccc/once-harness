# 协议模块（`@once/protocol`）

把宿主能力暴露为 JSON-RPC 2.0 的传输无关层：连接状态、`initialize`、admin 能力、插件管理方法与后续 WS/订阅。HTTP/WebSocket/stdio 只负责收发，方法语义都在这里。

- 源码：`packages/protocol/src`
- 公开入口：`@once/protocol`
- 体量预算：≤ 1800 行（当前 1680 行）
- 依赖：只依赖 `@once/host` 与 `ws`；**host / kernel 不得 import protocol**
- 状态：**M2-03 / M2-04 / M2-05 已实现**：方法层、通知、WS 守护进程/客户端、会话订阅与审批路由

---

## 1. 文件地图

| 文件 | 职责 |
| --- | --- |
| `jsonrpc.ts` | JSON-RPC 2.0 信封、错误码、解析与校验 |
| `connection.ts` | 单连接状态：`initialize` 必须先调用、capabilities 保存、admin 判定 |
| `methods.ts` | `plugin.*` / `config.*` 分发与宿主错误映射 |
| `server.ts` | `createProtocolServer(host)`、`plugins.changed` 通知扇出 |
| `endpoint.ts` | `host.json`（0600）读写、陈旧 pid 检测、单写者保护 |
| `peer.ts` | 传输无关的对端接口：通知 + 服务端请求（审批） |
| `sessions.ts` | 会话注册、订阅快照、事件扇出、审批路由 |
| `ws.ts` | WebSocket 守护进程：127.0.0.1、token、Origin、连接管理、服务端请求回包 |
| `client.ts` | WebSocket 客户端：连接、请求/通知、服务端请求处理 |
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
| `plugin.install` | `{ spec }` | `{ id, version, state, plugin, capabilities }`；需要 admin |
| `plugin.remove` | `{ id }` | `{ plugins, capabilities }`；需要 admin |
| `config.get` | `{}` | `{ config }`；需要 admin；`apiKey` / `token` / `secret` / `password` / `credential` 等字段返回 `[redacted]` |
| `config.set` | `{ key, value }` | `{ requiresReload }`；需要 admin |
| `session.create` | `{ cwd?, model? }` | `{ sessionId }` |
| `session.setModel` | `{ sessionId, model }` | `{ model }`；空闲会话才可切换 |
| `models.list` | `{}` | `{ providers: [{ provider, configured, models }], defaultModel }`；不需要 admin，不含凭据 |
| `session.resume` | `{ sessionId }` | `{ sessionId, messages, seq, model }` |
| `session.list` | `{}` | `{ sessions }` |
| `session.subscribe` | `{ sessionId }` | `{ snapshot, tools, model }`；快照含 `pendingApproval?` |
| `session.unsubscribe` | `{ sessionId }` | `{}` |
| `turn.submit` | `{ sessionId, input }` | `{ turnId }`；在 `turn.started` 后返回 |
| `turn.cancel` | `{ turnId }` | `{}` |
| `tools.list` | `{ sessionId? }` | `{ tools }` |
| `command.invoke` | `{ sessionId, name, args? }` | `{ content?, submit? }` |

说明：

- `plugin.*` 直接调用宿主 `enablePlugin` / `disablePlugin` / `reloadPlugin`，因此完整继承 drain、活跃 turn 拒绝、store 特例与 `plugins.changed` 行为。
- 会话只登记通过协议 `session.create` / `session.resume` 创建的句柄；未知会话返回 `invalid_params`，`data.code = unknown_session`。
- `models.list` 汇总注册表中 Provider 的 `listModels()` 与 `isConfigured()`；`configured=false` 表示插件已装载但缺少凭据，客户端据此引导配置，密钥本身永远不会出现在结果里。
- `session.setModel` 写入 durable 的 `session.model.changed`；活跃 turn 中拒绝并返回错误，客户端应在 turn 结束后再切换。
- `config.get` 要求 admin，并对疑似凭据字段递归脱敏（M4-01）；admin 客户端也拿不到 `${env:...}` / `${keychain:...}` 解析后的值。
- 参数校验失败 → `invalid_params`（-32602）；宿主生命周期错误 → `plugin_error`（-32010）；宿主安装/存储/配置错误 → `host_error`（-32013），`data.code` 为 `install_error` / `plugin_builtin` / `store_unavailable` 等。

### 安装与配置更新（M2-06）

- `plugin.install` 只接受 npm 包说明符（可带 `@version`），拒绝本地路径、URL、git 与含 shell 元字符的输入。
- 宿主以**参数数组**调用 npm，安装到 `<dataDir>/plugins`；目录内维护 `package.json` 与 `package-lock.json`，启动过程不会自动联网。
- 安装成功后立即装载并激活；`PluginStatus.builtin=false` 表示来自用户安装目录，可通过 `plugin.remove` 删除。
- `plugin.remove` 只删除用户安装的插件；内置/随发行版分发的插件返回 `plugin_builtin`，必须先停用再删除，且不能删除内置插件。
- `config.set` 支持 `model` 与 `pluginsConfig.<id>`：模型更新影响后续新会话；插件配置返回 `requiresReload: [id]`，由客户端显式 `plugin.reload` 生效。
- 项目级 `pluginsConfig` 仍整体忽略（插件尚无配置 schema），避免 clone 仓库即放宽策略。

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

## 5. 会话订阅与审批路由（M2-05）

### 订阅与事件

- `session.create` / `session.resume` 把 `SessionHandle` 登记到 `SessionHub`。
- `session.subscribe` 返回 `{ snapshot: { messages, status, seq, pendingApproval? }, tools, model }`；
  之后的事件从 `seq + 1` 开始以 `event` 通知推送。
- 只有订阅了该会话的连接收到事件；`session.unsubscribe` 立即停止推送。
- 不补发断线期间的 transient delta；客户端用快照对齐已提交消息，再继续接收增量。
- `turn.submit` 先订阅 `turn.started` 再启动 turn，取得 `turnId` 后立即返回；`turn.cancel` 直接调用内核取消。
- `tools.list` 返回注册表当前工具；`command.invoke` 只允许用户触发，模型不能调用。

### 审批

```text
kernel approve(req)
  → SessionHub 找到订阅该会话且声明 approval 的客户端
  → 向每个客户端发 approval.request（服务端 JSON-RPC 请求）
  → 第一个合法响应获胜；其余收到 approval.cancelled
  → 无客户端 / 全部断开 / 超时 / turn 取消 → 拒绝（kernel 回灌结构化错误）
```

- `approval.request` 的 `params` 与 `ApprovalRequest` 一致，另带 `requestId`（`approval-N`）。
- 客户端用同一 JSON-RPC id 回包 `{ allowed, scope?, reason? }`；非法响应视为该客户端不可用。
- 快照中的 `pendingApproval` 让断线/后订阅客户端接上同一逻辑审批；新订阅者会收到新的 `approval.request`。
- 全部审批客户端断开时按拒绝处理；kernel 的 `approvalTimeoutMs` 同样由 Hub 兜底，避免请求悬挂。
- `approval.cancelled` 携带 `{ requestId, reason }`；获胜客户端不收到该通知。
- Hub 在 `createProtocolServer` 中通过 `harness.setApprovalHandler` 安装；没有协议客户端时默认拒绝。

---

## 6. WebSocket 传输（M2-04）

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

## 7. 错误码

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
| `hostError` | -32013 | 宿主存储/初始化错误；`data.code` 细分 |

---

## 8. 安全边界

- 只有声明 `admin` 的客户端可以启停/重载插件、写配置、安装/删除插件；只读客户端只能 `plugin.list`。
- 审批只发给订阅该会话且声明 `approval` 的客户端；客户端只负责展示与回包，不做权限判定（判定在策略插件与内核）。
- 协议层不执行代码、不读写安装目录；安装边界与 lockfile 在 M2-06 实现。
- 错误消息可以包含插件 id、状态与宿主错误文本，但不得包含插件配置中的机密；`config.get` 因此要求 admin。
- WS 握手校验随机 token 与 Origin；token 只存在于内存、启动输出与 0600 的 endpoint 文件，不写入会话日志。
- 协议层不假设连接来源可信；未来对外监听必须经过显式安全评审。

---

## 9. 测试

`packages/protocol/test/protocol.test.ts`（方法层）：

| 覆盖 |
| --- |
| `initialize` 成功结果、版本/服务端信息、插件与能力快照 |
| 未初始化拦截、版本不匹配、重复初始化 |
| admin 门禁：`plugin.list` 可用，插件管理被拒绝 |
| `plugin.disable` / `enable` / `reload` 与未知插件错误 |
| 非法安装说明符、内置插件删除错误 |
| config.set 更新 model / pluginsConfig 与 `requiresReload` |
| `config.get` 对 apiKey / token / password 等字段脱敏，普通字段不变 |
| 经协议安装/删除用户插件并刷新 plugin.list |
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
| WS 审批请求 → 客户端响应 → turn 继续 |
| 同一数据目录第二个宿主被拒绝 |

`packages/protocol/test/sessions.test.ts`（订阅与审批）：

| 覆盖 |
| --- |
| session.create/subscribe 快照、turn.submit 事件顺序与 seq |
| session.unsubscribe 后不再推送 |
| turn.cancel → aborted |
| tools.list / command.invoke |
| 多客户端审批首响获胜、其余 cancelled |
| 无 approval 客户端 / 全部断开 → 拒绝且 turn 继续 |
| 后订阅客户端从快照拿到 pendingApproval 并响应 |

CLI `serve` / `attach` 由 `apps/cli/test/args.test.ts` 覆盖参数解析，并在本地做过真实子进程冒烟。双平台 CI 执行全部测试。
