# Sidecar 进程隔离插件（`@once/plugin-sidecar`）

把指定插件模块放到子进程运行：父进程只看到普通的 `Plugin` 代理，工具 / Provider / 命令 / 钩子 / 事件通过 NDJSON 协议转发；**内核契约不变**。

- 源码：`plugins/sidecar/src`
- 公开入口：`@once/plugin-sidecar`
- 体量预算：≤ 1200 行（XL 可选插件，超出默认插件 800 上限，已在 architecture §2.4 列明）
- 状态：**M4-03 已实现**；不在默认发行版插件集里

---

## 1. 边界

| 是 | 不是 |
| --- | --- |
| 进程级隔离：崩溃、未捕获异常、事件循环阻塞不影响宿主 | 安全沙箱：子进程有完整 Node 权限（文件 / 网络 / 子进程） |
| 能力 API：子进程只拿到按开关裁剪的 `PluginContext` 子集 | 强制系统调用限制（seccomp / 容器） |
| 环境变量过滤：只继承 PATH/HOME/SystemRoot/TEMP 等白名单 | 跨机器隔离或持久 sidecar 宿主 |
| 内核零改动：父进程注册普通 Tool / Provider / Command / Hook | 子进程内 `resolveProvider` / `registerStore` |

不可信代码仍然不应通过 sidecar 运行；它解决的是崩溃与资源边界，不是权限边界。

---

## 2. 配置

```json
{
  "plugins": ["@once/plugin-sidecar"],
  "pluginsConfig": {
    "@once/plugin-sidecar": {
      "module": "/abs/path/to/my-plugin.mjs",
      "capabilities": ["tools", "hooks", "events"],
      "config": { "anything": "passed to child ctx.config" },
      "setupTimeoutMs": 5000,
      "callTimeoutMs": 60000,
      "disposeTimeoutMs": 2000,
      "maxMessageBytes": 10485760,
      "env": { "EXTRA": "value" }
    }
  }
}
```

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `module` | 必填 | 子进程加载的模块：绝对路径或包说明符；拒绝相对路径 |
| `capabilities` | 全部 | `tools` / `providers` / `commands` / `hooks` / `events` |
| `config` | `{}` | 原样作为子进程 `ctx.config` |
| `setupTimeoutMs` | 5,000 | 等待 `ready` 的时间；超时 kill 子进程 |
| `callTimeoutMs` | 60,000 | 单次工具/命令/钩子调用 / Provider 请求的超时基准 |
| `disposeTimeoutMs` | 2,000 | 发送 `shutdown` 后等待退出的时间，超时 `killTree` |
| `maxMessageBytes` | 10MB | 单条 NDJSON 上限，超限立即失败 |
| `env` | 无 | 追加给子进程的环境变量 |

项目级配置仍不能引入插件；`module` 只应出现在用户级配置或 CLI 显式声明中。

---

## 3. 协议

stdin/stdout 上的 NDJSON，首条消息必须是 `init`：

```text
父 → 子：init {protocolVersion, id, module, dataDir, config, capabilities}
子 → 父：ready {manifest} | setup-error {error}
父 → 子：request {id, method, params}        // tool.call / tool.preview / command.call / hook.run
子 → 父：response {id, result | error}
父 → 子：provider.start {streamId, providerId, request}
子 → 父：provider.event / provider.end / provider.error
父 → 子：provider.cancel、event、shutdown
子 → 父：emit {type, data, opts}
```

- `ready.manifest` 列出被代理的工具描述、Provider（含 models）、命令、钩子（含 priority）与是否订阅事件。
- 父进程会校验清单：数量上限（tools 100 / providers 10 / commands 20 / hooks 16）与能力开关；子进程注册未授予的能力会在 setup 阶段失败。
- 超长行（`maxMessageBytes`）立即失败，避免无界内存。

---

## 4. 代理语义

- **工具**：`execute` 转发 `tool.call`，返回 `{content, isError?, data?}`；子进程崩溃后调用返回 `[sidecar_unavailable] ...`，不抛到内核。`preview` 仅在子进程声明 `hasPreview` 时转发。
- **Provider**：父进程注册的 `stream` 是 AsyncIterable，逐个 `provider.event` 产出；`provider.end` 结束，`provider.error` 抛错；`signal.abort` 发送 `provider.cancel` 并结束流。
- **命令**：转发 `command.call`（含 `SessionView` 快照）。
- **钩子**：父进程按子进程声明的 priority 注册代理；`hook.run` 返回原始 `Decision` 或 undefined，`tool.before` 仍由内核聚合 deny > ask > allow。
- **事件**：子进程 `subscribe` 后，父进程把每个事件转发过去；子进程 `emit` 必须是 `plugin:` 前缀，父进程用 `ctx.emit` 再广播。
- 所有代理都经既有注册表/钩子总线提交，因此插件卸载、suspend、drain 语义与本地插件一致。

---

## 5. 崩溃与关闭

- 子进程退出 / 报错：挂起请求与 Provider 流立即失败（`SidecarError('unavailable')`），之后所有调用快速失败；宿主与其他插件不受影响。
- 不自动重启；需要恢复时由用户 `plugin enable/reload`。
- 卸载 / drain：`onDispose` 发送 `shutdown`，等待 `disposeTimeoutMs`，超时 `killTree`。
- `shutdown` 期间子进程按反序执行 `onDispose`，再退出。

---

## 6. 测试

`plugins/sidecar/test/sidecar.test.ts`（7 个，真实子进程）：

- 配置默认值、相对路径拒绝、能力过滤、childConfig/env 透传；
- 工具执行、preview、子进程 `emit` 回到父进程并被订阅者看到；
- Provider 流式事件转发；
- 命令与 `tool.before` 钩子（deny）转发；
- 未授予能力在 setup 阶段拒绝；
- 子进程崩溃返回 `[sidecar_unavailable]`，宿主可继续关闭；
- 父进程事件投递到子进程（`sidecar_events` 计数）。

双平台 CI 运行；Windows 使用同一个 `node` 子进程入口。

---

## 7. 已知限制

- 工具调用不支持中途取消（父进程超时/abort 后结果被丢弃，子进程仍会跑完）；Provider 支持 `cancel`。
- 不支持 `registerStore`、`resolveProvider`、`ctx.inspect()` 看到宿主注册表；子进程只能看到自己的贡献。
- 不自动重启，不保留子进程状态；`module` 变更需要 reload。
- 进程隔离不是安全边界：不可信插件仍需用户自行评估。
