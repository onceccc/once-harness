# 宿主模块（`@once/host`）

宿主把内核跑起来：加载配置、解析并装载插件、连接 store、转发审批与事件。它不含工具、策略或模型实现。

- 源码：`packages/host/src`
- 公开入口：`@once/host`；内存发行版：`@once/host/demo`
- 体量预算：≤ 2100 行（当前 2034 行）
- 状态：**M0 + M1 + M2-01/02/06 已实现**；JSON-RPC 方法层与传输在 `@once/protocol`（M2-03..05），CLI 插件命令在 M2-09

---

## 1. 职责边界

| 宿主负责 | 宿主不负责 |
| --- | --- |
| 配置分层、信任边界、env / keychain 插值 | 权限判定（策略插件） |
| 插件解析、manifest 校验、装载、生命周期与 drain | 工具执行语义 |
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
  config: { model: 'vendor/model', cwd: '/work' }, // CLI 覆盖（最高）
  configFiles: false,                     // 关闭文件；默认读取上面两个路径
  cwd: '/default-work',                   // 用户配置与显式 config 覆盖优先；缺省落入此处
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
| `cwd` | 用户级配置作为默认工作目录；显式 CLI/宿主覆盖优先；项目配置不可改 |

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

### env 与 keychain 插值（M4-01）

字符串中支持 `${env:NAME}` 与 `${keychain:NAME}`，递归应用于整份配置：

- 两者都在宿主解析，不进入日志或事件；解析后的配置通过 `PluginContext.config` 只读地传给插件，插件不得把它写入日志/事件。
- `${env:NAME}` 缺失时抛 `ConfigError`，消息只包含变量名。
- `${keychain:NAME}` 调用 `@once/platform` 的 `keychainGet`；同一名字在单次加载内只查一次。
  - 命中：直接使用；
  - 缺失或钥匙串不可用：回退同名环境变量，`warnings` 里各告警一次（含「回退到环境变量」字样）；
  - 两者都没有：`ConfigError`，消息只包含名字。
- 测试通过 `LoadHostConfigOptions.keychain` 注入替身（`{ get(name) }`），不触碰真实钥匙串。
- `config.get` 在协议层对 `apiKey` / `token` / `secret` / `password` / `credential` 等字段脱敏，避免解析后的值外泄。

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
  → discovered → loading → createPluginContext（暂存）
  → setup（可超时）→ commit（原子）→ active / failed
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

`PluginState.state`：`discovered` / `loading` / `active` / `draining` / `unloaded` / `failed` / `skipped`，失败带 `lastError` 与来源。

### 失败隔离与原子性

- 单个插件 setup 抛错/超时/注册冲突 → 回滚该插件，其他插件继续。
- 一个插件失败不会阻止宿主启动。
- setup 超时后，迟到的注册因暂存区已撤销而失败；宿主在该 setup Promise 上挂接处理并记录「迟到的注册已被忽略」告警，不会产生 unhandled rejection。
- 热启停已由 `PluginLifecycle` 提供（见下一节）；安装与协议层在 M2 后续。

---

## 4. 生命周期与 drain

`PluginLifecycle`（`packages/host/src/plugin-lifecycle.ts`）持有状态机，内核只提供 `suspendPlugin`、`revokePlugin` 与 `PluginOperations`。

```text
discovered → loading → active → draining → unloaded
                  ↘ failed
```

`drainPlugin(id, opts)` 的执行顺序：

1. store 特例：有活跃会话且未 `force` → 抛 `PluginLifecycleError('store_in_use')`。
2. `suspendPlugin(id, true)`，工具/Provider/命令解析与钩子聚合立即忽略该插件。
3. `operations.wait`：
   - `mode: 'wait'`（默认）等待工具、Provider、命令、钩子在途归零，最多 `drainTimeoutMs`；
   - 超时自动转 abort；`mode: 'abort'` 直接触发全部在途信号的 abort；
   - abort 后只等待 `tool/provider/command` 归零，钩子不阻塞卸载。
4. store 插件先 `persister.close()`（flush），再 dispose。
5. `plugin.dispose()`（超时 `disposeTimeoutMs`，默认 2s）→ `harness.revokePlugin(id, { timeoutMs })` 撤销贡献与 `onDispose`。
6. store 卸载后 `selectedStore` 清空：`hasStore()` 变 false、`resume/list` 退化为不可用，已有会话继续在内存中运行。
7. 推送 `plugins.changed`（draining / unloaded），更新 `session.created` 使用的活跃插件集。

`drainPlugin(storeId)` 有活跃会话时默认拒绝（`PluginLifecycleError('store_in_use')`）；`force: true` 先 flush 再关闭，会话继续在内存中运行但不再可恢复。

在途行为：

| 在途对象 | wait | abort |
| --- | --- | --- |
| 工具 | 跑完并回灌结果 | 回灌 `[aborted]` 错误，turn 继续 |
| Provider 流 | 等当前 turn 结束 | 中止流，turn 标记 `aborted` |
| 命令 | 跑完 | 返回 `HarnessError('aborted')` |
| 钩子 | 当前调用跑完 | 不等待 |

失败隔离：

- `dispose` 抛错 → 记日志，继续撤销。
- `dispose` 超时 → 记录「疑似资源泄漏」，继续强制撤销。
- drain 一个插件失败不会阻止其他插件或宿主关闭。
- `close()` 对全部插件调用 `unloadAll({ mode: 'abort', force: true })`，先关闭 persister。

### 热启停与 reload（M2-02）

| 方法 | 行为 |
| --- | --- |
| `disablePlugin(id, opts)` | 与 `drainPlugin` 相同；`unloaded` 后能力立即消失 |
| `enablePlugin(id)` | 复用首次装载来源重新 setup：对象插件直接重新 setup；包/路径插件重新 import |
| `reloadPlugin(id, { force?, timeoutMs? })` | 先 drain 再重新装载；默认拒绝活跃 turn 与在途操作 |

- 装载来源保存在宿主：`inline` 直接复用插件对象；`spec` 重新调用 `loadPluginModule`，入口 URL 追加 `?v=<mtime>`，文件变化后不会命中旧 ESM 缓存。
- 默认拒绝：`harness.activeTurnIds()` 非空或该插件有在途操作 → `PluginLifecycleError('plugin_busy')`。
- `force: true`：先 `cancelTurn` 中止全部活跃 turn，再以 `abort` 模式 drain，最后重新装载。
- store 插件 reload 沿用 store 特例：有活跃会话默认 `store_in_use`；`force` 先 flush/关闭，再重新 `init` 并接回 persister。
- reload 时 setup 失败 → 状态 `failed`，记录 `lastError`，不影响其他插件；该记录仍可再次 `enable` / `reload`。
- 首次 import 就失败的配置项只记录为 `failed`（id 为 spec），没有可复用的激活来源；协议层应提示用户修正配置后重启或重新声明。
- 所有状态变化都会推送 `plugins.changed`。

---

## 5. Store 与事件落盘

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

## 6. Host API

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
  drainPlugin(id, opts?): Promise<PluginState>;   // wait/abort/force
  enablePlugin(id): Promise<PluginState>;
  disablePlugin(id, opts?): Promise<PluginState>; // = drain
  reloadPlugin(id, { force?, timeoutMs? }): Promise<PluginState>;
  installPlugin(spec): Promise<{ id, version, state }>;
  removePlugin(id): Promise<void>;
  isBuiltinPlugin(id): boolean;
  setConfig(key, value): { requiresReload: string[] };
  liveSessionIds(): string[];
  flush(): Promise<void>;
  hasStore(): boolean;
  close(): Promise<void>;
}

type DrainPluginOptions = {
  mode?: 'wait' | 'abort';
  timeoutMs?: number;   // 覆盖该插件的 drainTimeoutMs
  force?: boolean;      // store 有活跃会话时强制卸载
};
```

`close()` 顺序：`persister.close()`（flush）→ 逆序 drain 全部插件（abort + force）→ `setPluginIds([])`。每个 drain 内部仍先 `plugin.dispose()` 再 `revokePlugin`（onDispose）。

三个超时都可按插件覆写：`pluginsConfig.<id>.setupTimeoutMs` / `drainTimeoutMs` / `disposeTimeoutMs`；未设置时用 `limits` 的全局默认值。

### 安装与配置（M2-06）

- `installPlugin(spec)`：
  - 只接受 npm 包说明符；本地路径、URL、git 与 shell 元字符一律拒绝。
  - 在 `<dataDir>/plugins`（或 `HostOptions.installDir`）初始化 `package.json`，以参数数组调用 npm（`npm_execpath` 可用时用当前 npm 的 JS 入口），生成 `package-lock.json`。
  - 安装后立即装载并激活；`installedIds` 标记为可删除，`PluginStatus.builtin=false`。
- `removePlugin(id)`：先 drain，再 `npm uninstall`，删除激活来源与状态记录；非安装插件（内置/配置声明）抛 `plugin_builtin`。
- `setConfig(key, value)`：
  - `model` → 影响后续新会话，`requiresReload: []`；
  - `pluginsConfig.<id>` → 更新宿主侧插件配置，返回 `requiresReload: [id]`，由 `plugin.reload` 显式生效；
  - 其它键 → `config_invalid`。
- 项目级 `pluginsConfig` 仍整体忽略（插件尚无配置 schema），保持“项目不能放宽策略”的安全默认。
- 测试通过注入 `npmRunner` 避免真实联网。

---

## 7. 当前限制

- 项目 `pluginsConfig` 被整体忽略（M1 保守策略，M2-06 细化）。
- CLI 已接入文件配置、`--plugin`、`--no-config` 与 `--data-dir`；默认发行版通过 `defaults` 层提供。
- 只支持一个活跃 store；多 store 选择/冲突检测在 M2。
- 已提供 `enablePlugin` / `disablePlugin` / `reloadPlugin`、`installPlugin` / `removePlugin` 与 `setConfig`；JSON-RPC `plugin.*` 方法在 `@once/protocol`（M2-03..06），CLI 插件命令属于 M2-09。
- 项目级 `pluginsConfig` 继续整体忽略；插件声明配置 schema 后再放开收紧能力。
- 首次 import 失败的配置项没有可复用激活来源，不能直接 enable；需要修正配置或通过 CLI 重新声明。
- npm 安装、lockfile、`plugin add/remove` 属于 M2。
- 对象插件（`HostOptions.plugins`）不需要 manifest，仅用于测试与内嵌发行版；通过配置装载的插件必须带 manifest。
- 插件进程内可信；不可信能力走 MCP（M2）。

---

## 8. 测试

| 文件 | 覆盖 |
| --- | --- |
| `host.test.ts` | 演示发行版、失败隔离、setup 超时、冲突、审批、close 顺序 |
| `lifecycle.test.ts` | drain wait/abort、在途工具、dispose 超时/抛错、迟到注册、store force、plugins.changed |
| `hotplug.test.ts` | disable/enable、reload、活跃 turn 拒绝/force、ESM mtime 刷新、store reload、setConfig、reload 失败隔离 |
| `install.test.ts` | npm 参数数组、lockfile、安装/删除、builtin 保护、非法说明符 |
| `config.test.ts` | 分层优先级、项目收紧、env 插值、keychain 命中/回退/不可用与缓存、错误类型、默认值 |
| `version.test.ts` | semver 比较器、caret/tilde、OR |
| `plugin-loader.test.ts` | 本地/裸包加载、manifest 各失败分支、平台跳过、默认导出 |
| `host-store.test.ts` | durable 落盘、flush、resume、继续对话、双写者拒绝、store 不一致、配置动态加载 |

双平台 CI 执行；临时目录使用 `mkdtemp` 并在测试结束清理。
