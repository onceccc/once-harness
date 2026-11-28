# 宿主模块（`@once/host`）

宿主把内核跑起来：读配置、装载插件、注入 ID/时间/日志、把审批请求转给客户端、把事件转给存储或 UI。它**不含业务能力**，也不实现循环、权限或工具。

- 源码：`packages/host/src`
- 公开入口：`@once/host`；内存发行版：`@once/host/demo`
- 体量预算：≤ 2000 行；第三方运行依赖最多 1 个（预留 `ws`，M0 实际为 0）
- 依赖：`@once/kernel`；M0 还声明了 `@once/platform` 以备平台能力接入

---

## 1. 职责边界

| 宿主负责 | 宿主不负责 |
| --- | --- |
| 配置默认值与路径解析 | 权限判定（策略插件） |
| 插件装载、setup 超时、失败隔离、卸载 | 工具执行语义 |
| 生成会话/插件上下文与日志 | 循环编排（内核） |
| 审批桥（客户端可替换） | 事件折叠（内核） |
| 事件扇出（存储/协议/UI） | 提示词与上下文压缩（插件） |

---

## 2. `createHost` 装载流程

```ts
const host = await createHost({
  config: {
    model: 'mock/scripted',
    cwd: '/work',
    dataDir: '/tmp/once',
    limits: { setupTimeoutMs: 5000 },
    pluginsConfig: { '@once/plugin-demo-policy': { mode: 'ask' } },
  },
  plugins: createMemoryDistribution(),
  approve,
  logger,
  onEvent: (event) => renderer.onEvent(event),
});
```

实际步骤：

1. `resolveHostConfig` 补全 `cwd`（默认 `process.cwd()`）与 `dataDir`（默认 `~/.once`）。
2. `createHarness` 注入 `harnessVersion`、`newId`（默认 `prefix-randomUUID`）、`now`、limits、默认 Provider、审批器、日志。
3. 若有 `onEvent`，订阅内核全部事件。
4. 逐个装载插件（顺序即配置顺序）：
   - 校验 id 非空、不重复；
   - `createPluginContext` 打开暂存；
   - `plugin.setup(ctx)` 用 `Promise.race` 加 `setupTimeoutMs`；
   - `commitPlugin` 原子提交；
   - 成功 → `active`；任何异常/超时/冲突 → 回滚并记录 `failed + lastError`；
   - 单个插件失败不会阻止其余插件装载。
5. `harness.setPluginIds(activeIds)`：后续 `session.created` 记录创建时的插件集。
6. 返回 `Host`：`harness`、`config`、`pluginStates()`、`activePluginIds()`、`createSession`、`replaySession`、`close`。

### 失败处理

| 失败点 | 宿主行为 |
| --- | --- |
| 插件缺少 id / id 重复 | 标记该插件 `failed`，继续 |
| `setup` 抛错 | `revokePlugin` 回滚，`failed` |
| `setup` 超时 | 同上；迟到的注册会因暂存关闭而失败 |
| 注册冲突 | `commitPlugin` 抛错 → 回滚 → `failed` |
| `plugin.dispose` 抛错 | 记日志，继续撤销与关闭 |
| `onDispose` 抛错 | 内核记日志，继续其余清理 |

### 关闭顺序

```text
host.close()
  → 逆序遍历 active 插件
      → plugin.dispose?.()
      → harness.revokePlugin(id)  // 撤销贡献 + 反序 onDispose
      → state = unloaded
  → harness.setPluginIds([])
```

M0 没有会话关闭 API；`session.end` 钩子与 store flush 在 M1/M2 接入。

---

## 3. 配置（M0 现状）

`resolveHostConfig` 接受：

| 字段 | 必填 | 默认 | 说明 |
| --- | :---: | --- | --- |
| `model` | ✅ | — | `<providerId>/<modelId>` |
| `cwd` | | `process.cwd()` | 会话工作目录 |
| `dataDir` | | `~/.once` | 插件 `dataDir` 的根；M0 不写盘 |
| `defaultProviderId` | | — | 模型无前缀时使用 |
| `limits` | | 内核默认 | 逐项覆盖 |
| `pluginsConfig` | | `{}` | 按插件 id 传入 `PluginContext.config` |

M1-10 将加入：用户/项目配置文件、`${env:...}` 插值、项目配置只能收紧、插件解析与 npm 安装。当前不要依赖文件配置。

---

## 4. 日志

`createConsoleLogger()` 写 stderr（避免污染 CLI 的 stdout 事件流）：

- 格式：`[once:level] message {json}`
- `ONCE_DEBUG=1` 或 `{ debug: true }` 才输出 debug
- 测试使用内核导出的 `silentLogger`

日志不得包含凭据；M1 的 env 插值解析也必须保证秘密不进入日志、事件、导出。

---

## 5. M0 内存发行版（`@once/host/demo`）

用途：在没有真实模型与文件系统的情况下验证内核闭环。它是演示，不是 v1 默认发行版。

| 插件 id | 提供 | 行为 |
| --- | --- | --- |
| `@once/plugin-demo-mock-provider` | Provider `mock` / 模型 `scripted` | 没有工具结果时调用工具；有工具结果时输出总结 |
| `@once/plugin-demo-tools` | `echo`、`demo_write` | echo 只读；demo_write 需审批、带 diff preview、不落盘 |
| `@once/plugin-demo-policy` | `tool.before` / `approval.resolved` | 只读放行；写入 ask；支持 ask/allow/deny；记住会话级授权 |
| `@once/plugin-demo-prompt` | `context.build` | 追加静态系统段（M1-07 才加入 cwd/平台信息） |

Mock Provider 的脚本规则：

- 取最后一条 user 消息之后的工具结果；
- 有工具结果 → 输出 `已完成工具调用。结果：...`；
- 无工具结果 → 用户文本以 `write:` 开头调用 `demo_write`，否则调用 `echo`；
- 工具参数 JSON 分成两段 delta 发送，覆盖流式组装；
- 每次调用附带确定性 usage。

策略模式优先级：`pluginsConfig[<policy id>].mode` > `createMemoryDistribution({ policyMode })` > `ask`。CLI 的 `--yes` 只通过配置把策略切到 `allow`，内核仍然收到 allow 决策并写 `tool.decided`。

---

## 6. 审批桥

宿主把 `approve` 原样交给内核；内核负责超时、取消与拒绝语义。宿主/客户端只负责展示与收集响应：

- `ApprovalRequest` 含 `tool`、`input`、可选 `preview`（title/detail/diff）与 `risk`。
- 返回 `{ allowed, scope?: 'once' | 'session', reason? }`。
- 客户端断开或没有审批器时内核按拒绝处理；M2 会加入多客户端首响获胜与重路由。
- CLI 实现见 [cli.md](cli.md#3-审批交互)。

---

## 7. 扩展落点

| 目标 | 在哪做 | 阶段 |
| --- | --- | --- |
| 文件/环境配置分层 | `config.ts` + 新 loader | M1-10 |
| JSONL 会话存储 | 插件 + 宿主把 durable 事件交给 store | M1-09 |
| 动态 ESM 装载、清单校验 | 新 `plugin-loader` | M2 |
| 运行中启停/重载/drain | 新 `plugin-lifecycle`，调用内核 suspend/revoke/context | M2 |
| JSON-RPC stdio/WS | 新 `transport`，订阅事件、转审批 | M2 |
| 桌面 utilityProcess | M3 在 Electron main 中拉起宿主 | M3 |

宿主超预算时先拆 `host-core` / `host-plugins` / `host-transport`，不要把逻辑挤回内核。

---

## 8. 测试

`packages/host/test/host.test.ts` 覆盖：

- 演示发行版闭环与 close 后完全撤销；
- setup 抛错隔离；
- setup 超时隔离；
- 工具名冲突隔离；
- 审批拒绝 + diff preview 透传；
- 会话级授权跨 turn 生效；
- `dispose` → `onDispose` 顺序。

新增宿主行为时至少补一个失败路径测试；双平台行为变化同时更新 [testing.md](../testing.md)。
