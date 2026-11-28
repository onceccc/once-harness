# 宿主模块（`@once/host`）

宿主把内核跑起来：加载配置、解析并装载插件、连接 store、转发审批与事件。它不含工具、策略或模型实现。

- 源码：`packages/host/src`
- 公开入口：`@once/host`；内存发行版：`@once/host/demo`
- 体量预算：≤ 2000 行（当前 1181 行）
- 状态：**M0 + M1-10 已实现**；桌面 / 协议传输在 M2 / M3

---

## 1. 职责边界

| 宿主负责 | 宿主不负责 |
| --- | --- |
| 配置分层、信任边界、env 插值 | 权限判定（策略插件） |
| 插件解析、manifest 校验、装载与隔离 | 工具执行语义 |
| store 选择、durable 事件落盘、resume | 事件折叠（内核） |
| 审批桥、日志、ID/时间注入 | 提示词与压缩（插件） |
| 事件扇出（客户端 / 存储） | 循环编排（内核） |

---

## 2. 配置

### 来源与优先级

```text
内置默认值（HostOptions.defaults） < 用户 ~/.once/config.json < 项目 <cwd>/.once/config.json < CLI 覆盖
```

`HostOptions`：

```ts
const host = await createHost({
  defaults: { model: 'mock/scripted', plugins: [...] }, // 发行版内置默认
  config: { model: 'vendor/model' },       // CLI 覆盖（最高）
  configFiles: false,                     // 关闭文件；默认读取上面两个路径
  cwd: '/work',
  homeDir, env,                           // 可注入，测试用
  plugins: [/* 对象插件，测试/内嵌 */],
  pluginSpecs: ['./local-plugin'],        // 显式 CLI --plugin，受信任
  approve, logger, onEvent,
});
```

字段：

| 字段 | 说明 |
| --- | --- |
| `model` | 必填（合并后）；`<providerId>/<modelId>` |
| `plugins` | 插件包说明符 / 本地路径数组 |
| `store` | 选中的 store 插件 id |
| `limits` | 逐项覆盖内核限制 |
| `pluginsConfig` | 按插件 id 传给 `PluginContext.config` |
| `defaultProviderId` | 模型无前缀时使用 |
| `dataDir` | 用户数据目录，默认 `~/.once` |
| `cwd` | 仅宿主参数/CLI 生效；项目配置不可改 |

### 信任边界（M1）

- 内置默认层由发行版/CLI 提供，可声明默认插件集与 store；用户配置的 `plugins` 会替换它。
- **用户配置**可以声明插件包、本地路径、store、插件配置。
- **项目配置**只能：
  - 把 `plugins` 收紧为用户已声明插件的子集（等于禁用其余插件）；
  - 在用户已声明的插件中选择 `store`；
  - 覆盖 `model`、`limits`、`defaultProviderId`。
- “已声明插件”在无用户 `plugins` 时来自内置默认层；项目配置不能新增。项目配置中的**新包名、本地路径、未声明 store 一律忽略并告警**。
- 项目配置的 `dataDir` / `cwd` 忽略并告警。
- **M1 保守策略**：项目配置的 `pluginsConfig` 整体忽略并告警。原因：没有插件级“收紧 schema”时，项目可以通过配置放宽策略（例如把审批模式改为 allow）；等 M2-06 引入插件配置约束后再放开。
- CLI 覆盖（`config`、`pluginSpecs`）受信任；`--plugin` 本地路径每次启动都需重新声明。

### env 插值

字符串中支持 `${env:NAME}`，递归应用于整份配置：

- 在宿主解析，不进入日志或事件。
- 变量缺失时抛 `ConfigError`，消息只包含变量名，不包含其它值。
- 解析后的配置通过 `PluginContext.config` 只读地传给插件；插件不得把它写入日志/事件。

### 失败处理

| 情况 | 行为 |
| --- | --- |
| 配置文件缺失 | 跳过 |
| JSON 非法 / 字段类型错误 | `ConfigError`，宿主不启动 |
| 缺少 `model` | `ConfigError` |
| 项目配置越权项 | 忽略 + `warn`，继续启动 |

`loadHostConfig` 返回 `{ config, warnings, sources }`；`Host.warnings()` 暴露告警，宿主启动时写日志。

---

## 3. 插件装载

来源顺序：

1. `config.plugins`（文件/CLI 配置中的包说明符或本地路径）；
2. `HostOptions.plugins`（对象插件，测试/内嵌发行版）；
3. `HostOptions.pluginSpecs`（显式 `--plugin`）。

每个来源都经过同一套装载流程：

```text
解析说明符 → 读 package.json → 校验 harness 清单 → import → 校验 default export
  → createPluginContext（暂存）→ setup（可超时）→ commit（原子）
```

### 解析

- 裸包说明符：`import.meta.resolve`（Node ESM）。
- 本地路径 / `file:`：相对 `cwd` 解析；目录或文件均可，目录读其 `package.json`。
- 显式路径只允许用户配置或 CLI 传入；项目配置中的路径被忽略。

### manifest 校验

`package.json` 必须包含：

```json
{
  "type": "module",
  "harness": {
    "apiVersion": 1,
    "main": "./dist/index.js",
    "platforms": ["darwin", "win32"],
    "requires": { "harness": ">=0.0.0 <1.0.0" }
  }
}
```

| 检查 | 失败 |
| --- | --- |
| `apiVersion` 等于内核 `API_VERSION`（当前 1） | `PluginLoadError` → failed |
| `main` 非空，路径存在且可导入 | 加载失败 → failed |
| `platforms` 包含当前平台（缺省表示双平台） | `PluginSkippedError` → skipped |
| `requires.harness` 满足宿主版本（最小 semver 范围） | `PluginLoadError` → failed |
| 默认导出有 `id` 与 `setup` | `PluginLoadError` → failed |

`PluginState.state`：`active` / `failed` / `skipped` / `unloaded`，失败带 `lastError` 与来源。

### 失败隔离与原子性

- 单个插件 setup 抛错/超时/注册冲突 → 回滚该插件，其他插件继续。
- 一个插件失败不会阻止宿主启动。
- 安装/热重载不在 M1；`plugin.install`、`plugin.reload` 属于 M2。

---

## 4. Store 与事件落盘

装载完成后：

1. 读取 `registry.getStore()` 与 `getStoreOwner()`。
2. 选择规则：
   - `config.store` 为空且存在 store → 自动选择（此时不会注入 root，store 使用自身 `ctx.dataDir`；默认发行版应显式配置 store）；
   - `config.store` 等于 store 所有者 → 选中；
   - 不一致 / store 缺失 → 告警并退化为内存会话（`resume` 不可用）。
3. 选中 store 时，宿主自动给该插件注入 `pluginsConfig[id].root = dataDir`（若用户未显式配置），使 JSONL 存储落在 `<dataDir>/sessions`。
4. `store.init()` 失败（例如数据目录已有写者）→ 卸载全部已装载插件并抛 `HostError('store_init_failed')`，宿主不启动。这是宿主级硬失败，避免双写。
5. 订阅 `durable` 且带 `sessionId` 的事件，交给 `EventPersister`：
   - 每个事件先入缓冲，`setTimeout(0)` 后按会话分组批量 `append`；
   - 写失败只记日志，不阻断 turn；
   - `host.flush()` 显式等待落盘；`host.close()` 先 flush 再卸载插件（store 插件在 `onDispose` 中释放锁）。

### 恢复

```ts
const handle = await host.resumeSession('sess-1');
// store.load → harness.replaySession → 内核折叠 + 半截 turn 修复
```

- 缺失会话 → `SessionNotFoundError`。
- store 不可用 → `HostError('store_unavailable')`。
- 默认沿用 `session.created` 的 model；可用 `{ model }` 覆盖。
- `host.listSessions()` 返回 store 摘要；无 store 时为空数组。

---

## 5. Host API

```ts
interface Host {
  harness: Harness;
  config: HostConfig;
  pluginStates(): PluginState[];
  activePluginIds(): string[];
  warnings(): string[];
  createSession(input?): Promise<SessionHandle>;
  replaySession(events, fallback): Promise<SessionHandle>; // 内存事件
  resumeSession(sessionId, opts?): Promise<SessionHandle>; // 经 store
  listSessions(): Promise<SessionSummary[]>;
  flush(): Promise<void>;
  hasStore(): boolean;
  close(): Promise<void>;
}
```

`close()` 顺序：`persister.close()`（flush）→ 逆序 `plugin.dispose()` → `revokePlugin`（撤销贡献 + 反序 `onDispose`）→ `setPluginIds([])`。

---

## 6. 当前限制

- 项目 `pluginsConfig` 被整体忽略（M1 保守策略，M2-06 细化）。
- CLI 已接入文件配置、`--plugin`、`--no-config` 与 `--data-dir`；默认发行版通过 `defaults` 层提供。
- 只支持一个活跃 store；多 store 选择/冲突检测在 M2。
- npm 安装、lockfile、`plugin add/remove`、运行中 reload 属于 M2。
- 对象插件（`HostOptions.plugins`）不需要 manifest，仅用于测试与内嵌发行版；通过配置装载的插件必须带 manifest。
- 插件进程内可信；不可信能力走 MCP（M2）。

---

## 7. 测试

| 文件 | 覆盖 |
| --- | --- |
| `host.test.ts` | 演示发行版、失败隔离、setup 超时、冲突、审批、close 顺序 |
| `config.test.ts` | 分层优先级、项目收紧、env 插值、错误类型、默认值 |
| `version.test.ts` | semver 比较器、caret/tilde、OR |
| `plugin-loader.test.ts` | 本地/裸包加载、manifest 各失败分支、平台跳过、默认导出 |
| `host-store.test.ts` | durable 落盘、flush、resume、继续对话、双写者拒绝、store 不一致、配置动态加载 |

双平台 CI 执行；临时目录使用 `mkdtemp` 并在测试结束清理。
