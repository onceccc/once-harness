# @once/plugin-sidecar

进程隔离桥：把另一个插件放到子进程运行，宿主通过能力 API 代理它的注册与调用。

## 用途

在 `setup` 时启动一个 Node 子进程，加载配置指定的插件模块，并按子进程上报的 manifest 代理注册：

- 子进程崩溃、阻塞事件循环或抛错时，宿主与其他插件继续运行。
- 支持的能力：`tools`、`providers`、`commands`、`hooks`、`events`；未授予的能力在子进程注册时直接失败。
- 工具调用、Provider 流、命令、钩子与事件都通过 NDJSON 协议转发；内核契约不变。
- 子进程不可用时，挂起的工具调用返回 `[sidecar_unavailable]`；不会自动重启，需要 `plugin reload`。

## 配置

```json
{
  "plugins": ["@once/plugin-sidecar"],
  "pluginsConfig": {
    "@once/plugin-sidecar": {
      "module": "/Users/me/plugins/my-plugin.mjs",
      "capabilities": ["tools", "hooks", "events"],
      "config": { "foo": "bar" },
      "env": { "MY_TOKEN": "${env:MY_TOKEN}" }
    }
  }
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `module` | 必填 | 子进程加载的模块：绝对路径或包说明符，相对路径会被拒绝 |
| `capabilities` | 全部能力 | 允许子进程注册的能力集合 |
| `dataDir` | `"sidecar"` | 子进程 dataDir；相对路径按插件 dataDir 解析 |
| `config` | `{}` | 原样传给子进程插件的 `ctx.config` |
| `env` | 无 | 额外传给子进程的环境变量 |
| `setupTimeoutMs` | `5000` | 子进程启动与 ready 握手超时 |
| `callTimeoutMs` | `60000` | 工具/命令调用超时 |
| `disposeTimeoutMs` | `2000` | 关闭握手超时，超时后终止进程树 |
| `maxMessageBytes` | `10485760` | 单条 NDJSON 消息上限（10MB） |

## 注册能力

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| 代理 | 子进程 manifest 声明的工具 / Provider / 命令 / 钩子 / 事件 | 按 `capabilities` 过滤 |

插件自身不注册任何能力，只做进程与协议桥接。

## 权限与风险

- **这不是安全沙箱**：子进程仍有完整的文件与网络权限，只运行可信代码；隔离目的是故障与事件循环隔离，不是安全边界。
- 子进程环境变量按白名单构建（PATH、HOME、TEMP、LANG、TZ 等），只额外注入 `env`；宿主密钥不会自动继承。
- 子进程崩溃不会拖垮宿主，但该插件的在途调用会失败；需要手动 `plugin reload`。
- 大消息受 `maxMessageBytes` 限制；超过上限会失败而不是截断。
- 模块路径与包说明符来自用户级配置；项目级配置不能新增插件。
