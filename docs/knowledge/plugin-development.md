# 插件开发手册

插件是 once-harness 唯一的扩展方式：模型、工具、权限、提示词、压缩、存储、MCP 都通过插件提供。

- 插件作者只需要依赖 **`@once/plugin-sdk`**。
- 插件在宿主进程内运行，拥有完整 Node 权限；**安装插件等同于安装本地程序**，不要运行不可信插件。不可信能力走 MCP（M2）。
- 本文描述的是已实现契约（M0 + M1 + M2-01..07）。配置驱动的 ESM 动态装载与 manifest 校验、插件 drain、enable/disable/reload、npm 安装、协议层与 SDK 一致性测试均已可用；CLI 插件命令与 MCP 属于 M2 后续。仓库内测试与演示仍可使用对象插件直接装载。

---

## 1. 插件形态

一个插件是带 `id`、`setup(ctx)`、可选 `dispose()` 的对象：

```ts
import { definePlugin } from '@once/plugin-sdk';

export default definePlugin({
  id: '@once/plugin-example',
  setup(ctx) {
    // 在这里注册能力、钩子、订阅；注册先进入暂存区
  },
  async dispose() {
    // 可选：清理插件自己持有的资源（内核还会执行 onDispose）
  },
});
```

约定：

- `id` 全局唯一；正式插件建议使用 npm 包名。工具名、Provider id、命令名同样全局唯一。
- `setup` 期间是唯一允许注册 Tool / Provider / Command / Store 的时机；提交后调用 `register*` 会抛 `staging_closed`。
- 钩子与事件订阅可以在运行期通过返回的取消函数增删。
- 插件之间**不建立硬依赖**；需要协作时用 `ctx.inspect()` 探测能力并自行降级。
- 插件不得 import 其它插件的内部模块；协作只通过注册表与事件。
- 插件内存状态在卸载/重载后丢失；需要保留的数据写入 `ctx.dataDir`（宿主提供，M0 尚未真正落盘）。

---

## 2. 第一个工具插件

```ts
import { definePlugin } from '@once/plugin-sdk';

export default definePlugin({
  id: '@once/plugin-tools-hello',
  setup(ctx) {
    ctx.registerTool({
      name: 'hello',
      description: '向指定名字问好',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '要问候的名字' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      annotations: { readOnly: true, risk: 'low' },
      async execute(input, { signal, log }) {
        const { name } = input as { name: string };
        log.debug('hello 工具执行', { name });
        if (signal.aborted) throw new Error('aborted');
        return { content: `你好，${name}` };
      },
    });
  },
});
```

### 工具契约要点

| 字段 | 说明 |
| --- | --- |
| `name` | 全局唯一；模型看到的就是它 |
| `description` | 直接影响模型是否正确调用，写清“做什么、什么时候用” |
| `inputSchema` | 内核支持子集：`type`（含联合）/`properties`/`required`/`enum`/`items`/`additionalProperties`/`description` |
| `annotations.readOnly` | `true` 才允许并行；**不要虚报**，否则写操作会被并发执行 |
| `annotations.destructive` | 高危操作标记；策略插件通常直接拒绝 |
| `annotations.risk` | `low/medium/high`，供审批界面展示 |
| `execute(input, ctx)` | 返回 `{ content, isError?, data? }`；`content` 回灌给模型，`data` 仅供 UI |
| `preview(input, ctx)` | 仅在需要审批时调用；返回 `{ title, detail?, diff? }`，失败不会阻塞流程 |

`ToolContext`：`sessionId`、`callId`、`cwd`、`signal`、`log`。

实现建议：

- **只用工具影响世界**。不要提供 `eval` 或通用脚本逃逸口。
- 尊重 `signal`；长任务定期检查并释放资源。
- 工具抛异常不用自己包成 `isError`：内核会转成结构化错误；但返回 `isError: true` 可以给出更精确的提示。
- 写操作尽量幂等，并在内容里说明实际做了什么；崩溃窗口可能重跑（at-least-once）。
- 输出保持在 `maxToolOutputChars` 以内；大内容做摘要或分页，让模型知道信息不完整。
- 不要把长期密钥放进参数或结果：它们会进入 durable 事件。
- 路径必须基于 `ctx.cwd` 并防止逃逸（`..`、绝对路径、符号链接）；文件相关差异走 `@once/platform`。

### 权限与审批

工具**不需要**自己决定是否允许。默认情况下任何调用都会进入 `ask`，由策略插件判定、由审批客户端收集选择：

```text
tool.before 钩子聚合 → allow / ask / deny
  ask → 审批（preview + risk）→ 执行或拒绝
  deny → 不执行，模型收到结构化错误
```

内置工具应正确标注 `readOnly` / `destructive` / `risk`，而不是在 `execute` 里检查用户意图。

---

## 3. Provider 插件

Provider 负责把厂商流式协议翻译成内核增量；不解析工具参数、不执行工具、不做重试。

```ts
import { definePlugin, type Provider } from '@once/plugin-sdk';

const provider: Provider = {
  id: 'my-provider',
  listModels: () => [
    { id: 'fast', contextWindow: 128_000, supportsTools: true, supportsReasoning: true },
  ],
  async *stream(req, signal) {
    // req.model 已去掉 provider 前缀
    // req.system: PromptSection[]；req.messages: Message[]；req.tools: ToolSpec[]
    yield { type: 'text', index: 0, delta: '你好' };
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } };
    yield { type: 'finish', reason: 'stop' };
  },
};

export default definePlugin({
  id: '@once/plugin-provider-mine',
  setup(ctx) {
    ctx.registerProvider(provider);
  },
});
```

- `index` 是**内容块序号**，文本、推理、多个工具调用可以交错；内核按首次出现顺序组装。
- 工具参数只发 `tool_call_start`（id/name）与 `tool_call_delta`（JSON 字符串片段），不要解析。
- `signal` 必须一路传到网络请求；被取消时抛 AbortError。
- 错误直接抛出：内核把当前 turn 标记 `error` 并保留历史；不要静默重试。
- 模型解析：配置 `model` 为 `<providerId>/<modelId>`；无前缀时用 `defaultProviderId`，或唯一活跃 Provider。
- `listModels()` 至少声明 `contextWindow` 与 `supportsTools`；token 预算插件依赖它。
- 可选实现 `isConfigured()`：返回是否已有可用凭据（如 `apiKey` 或环境变量），桌面 `models.list` 据此提示配置；缺省视为已配置，不要返回密钥或其长度。

---

## 4. 策略插件

策略插件只返回决策，不执行工具、不弹窗。

```ts
import { definePlugin } from '@once/plugin-sdk';

export default definePlugin({
  id: '@once/plugin-policy-example',
  setup(ctx) {
    const mode = ctx.config.mode === 'allow' ? 'allow' : 'ask';
    const granted = new Set<string>();

    ctx.on('tool.before', ({ tool }) => {
      if (tool.annotations?.destructive) {
        return { action: 'deny', reason: '破坏性操作被策略拒绝' };
      }
      if (mode === 'allow') return { action: 'allow' };
      if (tool.annotations?.readOnly) return { action: 'allow' };
      if (granted.has(tool.name)) return { action: 'allow' };
      return { action: 'ask', reason: '该工具会修改环境' };
    });

    ctx.on('approval.resolved', ({ call, approval }) => {
      if (approval.allowed && approval.scope === 'session') granted.add(call.name);
    });
  },
});
```

规则：

- 多个策略插件同时存在时，聚合固定为 `deny > ask > allow`；任何插件不能放宽别人的 deny。
- `tool.before` 抛异常等同 deny（fail-closed）。
- 不要缓存“永久有效”的判断；插件可能被单独卸载，能力快照会变化。
- 非交互模式（`--yes`）只是把配置切到 `allow`；内核仍然记录 `tool.decided`，没有旁路。

---

## 5. 提示词与上下文插件

`context.build` 每次请求模型前执行，插件原地修改 `draft`：

```ts
ctx.on('context.build', ({ draft }) => {
  draft.system.unshift({ id: 'my.system', text: '你是...', cache: true });
  // 也可以：
  // draft.messages = compress(draft.messages);
  // draft.tools = draft.tools.filter(shouldExpose);
});
```

- 系统提示词不进入消息历史；每次请求重新组装，日志不含易变文案。
- 顺序执行，后一个插件看到前一个插件的修改；禁止并行假设。
- 压缩**只能改 `draft.messages`**，不得改写事件日志；这样历史永远可完整回放（M1-08）。
- 当前 M0 的 `ContextDraft` 不包含 cwd/平台信息；M1-07 会在 architecture.md 增加可选字段后再提供。现在不要依赖 `draft.cwd`。
- 过滤 `draft.tools` 是真正的白名单：dispatch 只执行本轮 draft 内的工具。

---

## 6. 命令与存储

### 命令

```ts
ctx.registerCommand({
  name: 'model',
  description: '查看或切换模型',
  async run({ session, args, log }) {
    return { content: `当前模型: ${session.model}`, submit: args || undefined };
  },
});
```

- 命令只由用户通过客户端触发，模型不能调用；它不是绕过工具权限的通道。
- `submit` 非空时，客户端可以把它作为下一条用户输入提交。

### 会话存储

```ts
ctx.registerStore(store); // 实现 SessionStore 契约
```

- 宿主最多选择一个活跃 store；由配置 `store` 指定，M0 尚未实现文件选择逻辑。
- `init` 应获取单写者锁，`append` 批量串行，`dispose` 前先 flush。
- 未指定且恰好一个候选时自动选中；多个候选且未指定时启动报错（M1 规则）。
- 没有 store 时回退内存会话，`resume` 不可用。

---

## 7. 事件与可观测性

```ts
ctx.subscribe((event) => {
  // 同步、快速、只读；用于审计、日志、指标
  if (event.type === 'tool.completed' && event.isError) metrics.inc('tool_error');
});
```

- 订阅回调不得修改会话状态或阻塞循环；异常只记日志。
- 插件自定义事件必须以 `plugin:` 开头，推荐 `plugin:<pluginId>:<name>`：

```ts
ctx.emit('plugin:@once/plugin-mine:progress', { done: 3, total: 10 }, {
  durable: false,          // 默认 false
  sessionId: session.id,   // 可选；缺省为宿主级事件
});
```

- 自定义 durable 事件用于审计与 UI；**内核不会替插件重放状态**。需要跨重启保留的状态写 `ctx.dataDir`。
- 不要把机密写进事件或日志。

---

## 8. 生命周期、冲突与热插拔

已实现（M2-01）：

- 三处暂存（能力 / 钩子 / 订阅），`commit` 原子提交，冲突整体失败；
- `revoke` 原子撤销并反序执行 `onDispose`；
- `suspend` 让插件立即退出解析与钩子聚合；
- 宿主状态机 `discovered → loading → active → draining → unloaded`，失败进入 `failed`；
- `drainPlugin(id, { mode, timeoutMs, force })`：wait 等待在途工具/Provider/命令/钩子，超时自动 abort；abort 模式触发工具/Provider/命令的 `AbortSignal`；
- `dispose` 默认 2s 超时，超时后强制撤销并记录疑似资源泄漏；`setup` 默认 5s；
- store 插件有活跃会话时默认拒绝卸载，`force` 会先 flush 再关闭。

M2-02 已实现：

- 宿主级 `enablePlugin` / `disablePlugin` / `reloadPlugin`；reload = drain + 重新 setup；
- 包/路径插件重新 import 时入口 URL 附加 mtime，文件变化后加载新代码；
- 默认拒绝活跃 turn 中 reload；`force` 会先中止活跃 turn 再 drain；
- 插件之间仍不建立硬依赖；缺能力时用 `inspect()` 降级。
- 协议层 `plugin.*` 与 CLI 插件命令在 M2-03 / M2-09。

插件应假设自己随时可能被停用：

- 卸载后继续使用 `ctx` 注册工具/钩子/订阅或发事件会抛 `plugin_unloaded`；插件代码不能靠迟到回调“复活”。
- 每次使用前 `ctx.inspect()` 查询同伴能力，不要 setup 时缓存后假设永久有效。
- 在途工具/Provider/命令应响应 abort（工具与 Provider 收到 `signal`，命令收到 `ctx.signal`）。
- `dispose` 与 `onDispose` 要幂等、快速、释放子进程/定时器/文件句柄；超过插件级 `disposeTimeoutMs` 会被强制撤销。
- 需要跨 reload 的状态写 `ctx.dataDir`，不要依赖内存。

---

## 9. 配置

宿主按插件 id 传入 `ctx.config`（只读对象）。示例：

```json
{
  "pluginsConfig": {
    "@once/plugin-tools-shell": { "shell": "auto" }
  }
}
```

- 修改配置**不会自动重启插件**；M2 由 `plugin.reload` 显式生效。
- 机密不要写进配置文件；使用 `${env:VAR}` 插值（M1-10 实现），解析在宿主，且不得出现在日志/事件/导出。
- 项目级配置只能收紧已安装插件的启停，不能引入新代码（M2-06）。

---

## 10. 测试插件

### 仓库内（M0）

测试使用脚本化 Provider、内存工具与 `createHarness`，不碰文件系统与网络：

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness } from '@once/kernel';
import { loadPlugin, createScriptedProvider, providerPlugin } from '../../kernel/test/helpers.ts';
import plugin from '../src/index.ts';

test('hello 工具闭环', async () => {
  const harness = createHarness({
    harnessVersion: 'test',
    newId: (prefix) => `${prefix}-1`,
    approve: async () => ({ allowed: true }),
  });
  const script = createScriptedProvider([
    { toolCalls: [{ name: 'hello', input: { name: 'once' } }] },
    { text: '完成' },
  ]);
  await loadPlugin(harness, providerPlugin('prov', script.provider));
  await loadPlugin(harness, plugin);
  const session = await harness.createSession({ cwd: '/work', model: 'scripted/model' });
  await session.run('hi');
  assert.equal(session.view().messages[2]?.role, 'tool');
});
```

至少覆盖：

- setup 成功与失败（暂存是否回滚）；
- 正常路径与错误路径；
- 权限 ask/deny/allow 三种结果；
- 卸载后不再收到调用/事件；
- dispose 幂等。

### SDK 测试工具（M2-07 已实现）

```ts
import { createTestKernel, runPluginConformanceTests } from '@once/plugin-sdk';

const kernel = createTestKernel({
  tools: [myTool],
  hooks: { 'context.build': ({ draft }) => draft.system.push({ id: 'x', text: 'sys' }) },
});
await kernel.run('hello');
kernel.events; // 收集事件

const report = await runPluginConformanceTests(plugin, {
  manifest: { apiVersion: 1, main: './dist/index.js' },
  platform: 'darwin',
});
if (!report.passed) console.error(report.cases.filter((item) => !item.passed));
```

- `createTestKernel` 提供内存 harness、默认回显 Provider、工具/钩子注入与 `loadPlugin`，不碰文件系统与网络。
- `runPluginConformanceTests` 覆盖：插件形态、清单（apiVersion/main/platforms）、setup、钩子取消、dispose 幂等、卸载、卸载后无残留、注册冲突。
- 返回 `{ pluginId, passed, cases[] }`；第三方插件发布前应全部通过。

---

## 11. 打包、清单与装载（M1-10 起）

插件是 ESM 包，默认导出 `definePlugin` 结果，`package.json` 带 `harness` 清单：

```json
{
  "name": "@once/plugin-tools-fs",
  "version": "1.2.0",
  "type": "module",
  "main": "./dist/index.js",
  "harness": {
    "apiVersion": 1,
    "main": "./dist/index.js",
    "platforms": ["darwin", "win32"],
    "requires": { "harness": ">=0.0.0 <1.0.0" }
  }
}
```

- `apiVersion` 必须等于内核 `API_VERSION`（当前 1）；不匹配拒绝装载。
- `main` 是宿主实际 import 的入口；`package.json.harness` 是装载前的校验依据。
- `platforms` 缺省表示双平台；不匹配时宿主标记 `skipped` 并说明原因。
- `requires.harness` 是唯一硬性版本约束；宿主使用最小 semver 范围判断，不匹配拒绝装载。
- 配置装载：用户级 `~/.once/config.json` 的 `plugins` 可以写包名或本地路径；CLI `--plugin <path>` 每次启动重新声明。项目级配置只能收紧已声明插件，不能新增包或路径。
- 默认导出必须是 `definePlugin` 的结果（含 `id` 与 `setup`）；否则装载失败。
- npm 安装（`once plugin add` / lockfile）与运行中 reload 属于 M2；当前插件需由宿主可解析的包或显式路径提供。
- 默认插件不使用原生模块；需要原生能力时自行承担双平台构建，或走 sidecar。

### 声明可配置项（桌面设置页）

`harness.config` 是可选的字段数组：声明后，桌面插件列表会为该插件显示设置按钮，表单写回 `pluginsConfig.<id>`。没有声明（或数组为空）的插件不显示设置入口。

```json
{
  "harness": {
    "apiVersion": 1,
    "main": "./dist/index.js",
    "config": [
      {
        "key": "mode",
        "label": "审批模式",
        "type": "select",
        "default": "ask",
        "options": [
          { "value": "ask", "label": "询问" },
          { "value": "allow", "label": "放行" }
        ],
        "description": "ask 交互审批；allow 直接放行非高危写入。"
      }
    ]
  }
}
```

字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `key` / `label` / `type` | 是 | 对应 `ctx.config` 的键、界面标题与控件类型 |
| `type` | 是 | `string` / `text`（多行）/ `number` / `boolean` / `select` / `json` |
| `default` | 否 | 未配置时表单展示的默认值；留空保存会删除该键，回退到插件自身默认 |
| `options` | `select` 必填 | `{ value, label }[]`；保存时校验取值 |
| `description` / `placeholder` | 否 | 表单说明与占位提示 |
| `secret` | 否 | 渲染为密码框；仍推荐配置 `${keychain:NAME}` / `${env:NAME}`，不要写明文 |

约束：

- 构建期 `scripts/build-plugin-docs.mjs` 只把**有 README** 的插件收进桌面目录；没有 README 的插件不会出现在桌面插件列表，也不会开放设置页。
- 桌面 main 只接受目录中登记的插件与字段，写入前按 `type` 校验；未知插件/字段直接拒绝。保存后自动重启宿主，让新配置生效。
- 设置表单只回读声明过的字段；未声明的配置（如 `apiKey` 之外的扩展键）保留但不展示。

### 仓库内插件的 README 验收

`npm run check` 要求每个 `plugins/*` 目录都有 `README.md`，且满足：

- 至少 200 字符，不是占位文档。
- 必须包含四个二级标题：`## 用途`、`## 配置`、`## 注册能力`、`## 权限与风险`。
- 用途说明它解决什么问题；配置给出字段表与默认值；注册能力列出工具/Provider/命令/钩子/事件；权限与风险写明磁盘、网络、密钥与不可信输入边界。

模板：

```md
# @once/plugin-example

一句话说明。

## 用途

## 配置

| 字段 | 默认值 | 说明 |

## 注册能力

| 类型 | 名称 | 说明 |

## 权限与风险

```

第三方插件不受此门禁约束（宿主装载不读取 README），但发布到 npm 时 README 会展示在包页面，建议同样提供。

桌面客户端会在「插件」tab 中展示这些 README：构建时由 `scripts/build-plugin-docs.mjs` 汇总为 `plugin-docs.json`，点击插件后主区域渲染。README 仍不是运行时契约，缺失只会让该插件显示「没有内置 README」。

---

## 12. 安全与反模式

| 反模式 | 后果 / 正确做法 |
| --- | --- |
| 在 `execute` 里自行弹窗或读 stdin | 审批必须走 `tool.before` + 内核审批，否则无法审计/超时/多客户端 |
| 虚报 `readOnly: true` | 写操作被并发执行，破坏一致性 |
| 在 `subscribe` 里修改会话或做重活 | 阻塞事件扇出；改为异步队列并只读 |
| setup 时缓存 `inspect()` 结果 | 同伴被卸载后仍调用不存在的工具；每次使用前查询 |
| 在插件间直接 import | 形成硬依赖，无法单独卸载；改用注册表/事件 |
| 使用 `process.platform` | 违反不变量；改用 `@once/platform` |
| 把密钥放进工具参数/结果 | 进入 durable 事件与日志；用 env 插值，必要时脱敏 |
| 注册通用 eval / 脚本逃逸 | 绕过工具权限模型；新增能力必须是具体工具 |
| 运行不可信插件 | 插件拥有完整 Node 权限；不可信能力走 MCP |
| 在 dispose 里做长任务 | 卸载可能被强制超时；清理应快速、幂等 |

---

## 13. 发布前检查清单

- [ ] 工具名/Provider id/命令名全局唯一，`id` 使用包名。
- [ ] `inputSchema` 可被模型理解，`additionalProperties: false`。
- [ ] annotations 真实：`readOnly`、`destructive`、`risk`。
- [ ] 错误路径有结构化信息，不吞异常。
- [ ] 尊重 abort；长任务可取消。
- [ ] 卸载后不再被调用，`onDispose`/`dispose` 幂等。
- [ ] 不依赖其它插件内部；缺失同伴时降级。
- [ ] 不泄露机密；日志与事件已脱敏。
- [ ] 平台差异只通过 `@once/platform`。
- [ ] 测试覆盖正常、错误、权限、卸载路径。
- [ ] 已同步更新 [plugin-api-reference.md](plugin-api-reference.md) 与 [progress.md](../progress.md)（若契约有变化，先改 architecture.md）。
