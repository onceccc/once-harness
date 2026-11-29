# 测试与验证

验证目标：**内核行为可复现、双平台一致、契约退化会被门禁拦截。**

---

## 1. 一条命令

```bash
npm install
npm run verify
```

`verify` 串联：

```text
typecheck (tsc -p tsconfig.json)
  → check (check-kernel + check-knowledge)
  → test (build 全部 workspace + node --test)
  → smoke (真实 CLI 子进程)
  → smoke:desktop (真实 Electron + utilityProcess 宿主)
```

| 命令 | 作用 | 失败意味着 |
| --- | --- | --- |
| `npm run typecheck` | 根 tsconfig 覆盖所有 src + test | 类型/导出不一致 |
| `npm run check` | 内核零 IO/零依赖/LOC、`process.platform` 收敛、知识库覆盖 | 架构不变量被破坏或文档未同步 |
| `npm run build` | 按依赖顺序 tsc 到各自 `dist` | 产物缺失 |
| `npm test` | 先 build，再 `node scripts/run-tests.mjs` | 行为回归 |
| `npm run smoke` | 跑 `apps/cli/dist/main.js` 两条闭环 | 端到端链路断裂 |
| `npm run smoke:desktop` | 真实启动 Electron，验证 utilityProcess 宿主、渲染层 WS、崩溃重启 | 桌面壳或宿主监管断裂（需要 Electron 二进制） |
| `npm run package:desktop:mac` / `:win` | 物化 staging 并生成 dmg / NSIS | 打包配置、asar 或依赖物化失败 |
| `npm run smoke:installer` | 挂载 dmg / 静默安装 NSIS 后启动，跑完整 UI 冒烟 | 安装包不可用或打包后路径失效 |
| `npm run report:signature` | 报告 codesign/公证/Authenticode 状态；加 `--require-signed` 时未签名即失败 | 签名构建未签名或公证未 staple |

单独运行某个测试文件：

```bash
npm run build
node --test packages/kernel/test/loop.test.ts
```

---

## 2. 测试运行方式

- Node 24 原生类型剥离直接运行 `.ts` 测试；测试通过包名 import 已构建的 `dist`，因此**先 build**。
- 测试文件里的相对导入要写 `.ts`（如 `./helpers.ts`）；根 tsconfig 已开启 `allowImportingTsExtensions`。
- 不要使用 `enum`、`namespace`、参数属性等不可剥离语法。
- 测试与源码都在 `npm run typecheck` 范围内。
- `scripts/run-tests.mjs` 递归收集 `packages/*/test`、`apps/*/test`、`plugins/*/test`，跨平台无需 shell glob。

布局：

```text
packages/kernel/test/
  helpers.ts            脚本化 Provider、工具、测试宿主
  hooks.test.ts         钩子顺序/聚合/fail-closed/暂存
  events.test.ts        seq、订阅生命周期
  registry.test.ts      注册表暂存/冲突/撤销/暂停
  session.test.ts       折叠/重放/半截 turn/未知事件
  loop.test.ts          闭环/审批/超时/取消/并发/并行调度
  dispatch.test.ts      直接调度/白名单/并发上限/preview 失败
  operations.test.ts    在途操作计数/等待/abort、Provider/工具/命令随插件中止
packages/host/test/host.test.ts    装载隔离/发行版/审批/关闭
apps/cli/test/args.test.ts         参数解析（chat/run/session/serve/attach/plugin）
packages/host/test/config.test.ts  配置优先级/信任边界/env
packages/host/test/version.test.ts semver 范围
packages/host/test/plugin-loader.test.ts  manifest 与 ESM 装载
packages/host/test/host-store.test.ts   store 落盘/resume/双写者
plugins/store-jsonl/test/store.test.ts  JSONL 存储、锁、崩溃恢复
plugins/tools-fs/test/tools-fs.test.ts    文件工具、路径防护、EOL/BOM、glob/grep
plugins/tools-shell/test/tools-shell.test.ts Shell 真实执行、UTF-8、退出码、超时、cwd
plugins/policy-default/test/policy.test.ts  策略模式、高危命令、会话授权
plugins/prompt-default/test/prompt.test.ts  系统段、cwd/平台、可移除
plugins/provider-anthropic/test/anthropic.test.ts  SSE/工具/推理/usage/错误
plugins/provider-openai/test/openai.test.ts          SSE/工具/请求翻译/本地网关
plugins/context-budget/test/context-budget.test.ts   阈值/裁剪/缓存/事件日志
plugins/mcp-bridge/test/mcp.test.ts                 M2-08 MCP 发现/调用/注解/进程清理
packages/host/test/e2e.test.ts                      M1 端到端：读写跑测/拒绝/崩溃/缺插件
packages/host/test/lifecycle.test.ts                M2-01 drain/超时/迟到注册/store force/plugins.changed
packages/host/test/hotplug.test.ts                  M2-02 enable/disable/reload/ESM 刷新/活跃 turn/setConfig
packages/host/test/install.test.ts                  M2-06 npm 安装/删除/lockfile/builtin
packages/protocol/test/protocol.test.ts              M2-03 initialize/admin/plugin.*/通知/错误码
packages/protocol/test/transport.test.ts             M2-04 WS/token/Origin/endpoint/单写者/通知/审批
packages/protocol/test/sessions.test.ts              M2-05 会话订阅/turn/审批路由/快照
packages/plugin-sdk/test/sdk.test.ts                 M2-07 createTestKernel/一致性测试
packages/plugin-sdk/test/official-plugins.test.ts    官方插件一致性测试（X-04）
packages/host/test/m2-acceptance.test.ts             M2-10 architecture §14 十条验收
apps/desktop/test/supervisor.test.ts                 M3-01 握手/崩溃重启/退避/stop
apps/desktop/test/host-process.test.ts               M3-01 真实宿主子进程、SIGKILL 恢复
apps/desktop/test/security.test.ts                   M3-01 窗口选项/CSP/preload 最小面
apps/desktop/test/client-state.test.ts               M3-02 事件折叠/seq 去重/工具卡/审批快照
apps/desktop/test/client-protocol.test.ts            M3-02 渲染层 JSON-RPC 客户端
apps/desktop/test/release-scripts.test.ts            M3-06 release notes / SHA256SUMS 脚本
```

---

## 3. 测试替身

`packages/kernel/test/helpers.ts` 提供：

```ts
// 确定性 harness：注入 id/时间，收集事件与审批请求
const { harness, events, approvals } = createTestKernel({
  limits: { maxSteps: 2 },
  approve: async () => ({ allowed: true, scope: 'session' }),
});

// 脚本化 Provider：每一步可以是文本 / 工具调用 / 错误 / 挂起
const script = createScriptedProvider([
  { toolCalls: [{ name: 'echo', input: { value: 'hi' } }] },
  { text: '最终答案' },
]);
await loadPlugin(harness, providerPlugin('prov', script.provider));
await loadPlugin(harness, toolsPlugin('tools', [testTool({ name: 'echo' })]));

// 等待异步条件，避免固定 sleep
await waitFor(() => script.calls.length === 1);

// 事件过滤
eventsOfType(events, 'tool.completed');
```

原则：

- 内核测试**不 mock 文件系统**，也不访问网络；需要这些能力时说明设计越界。
- 时间、随机 ID 由 harness 注入，断言可稳定。
- 取消/超时测试用真实 `AbortController` 与短超时（10–30ms），不要留悬挂定时器。
- 并行/串行用计数器与日志断言，不用脆弱的执行顺序假设。

---

## 4. 静态门禁

`scripts/check-kernel.mjs`：

1. `packages/kernel/src` 禁止 `node:*`、`@once/*`、越界相对 import、`process`、`require`。
2. `packages/kernel/package.json` 禁止任何运行时依赖。
3. 只有 `@once/host` 与 `@once/plugin-sdk` 可以依赖 `@once/kernel`。
4. 体量预算（非空非注释）：kernel ≤ 2600、plugin-sdk ≤ 400、platform ≤ 650、host ≤ 2100、protocol ≤ 1800、cli ≤ 900、desktop main ≤ 1500、每个默认插件 ≤ 800。
5. 除 `packages/platform` 外，任何 `src` 出现 `process.platform` 即失败。
6. protocol 只依赖 `@once/host` 与 `ws`，且只有 cli / desktop 可以依赖 protocol（host / kernel 不得反向 import）。
7. 桌面：`webPreferences` 必须无 Node/沙箱/上下文隔离；渲染页必须有严格 CSP 且不出现 `require`、`node:`、`process.`；preload 必须走 `contextBridge` 且不直接暴露 `ipcRenderer`；`app://once` 页面必须加载 `/client/app.js`。
8. 渲染层客户端（`apps/desktop/src/client`）禁止导入 `node:`/`electron`、使用 `process.`、`innerHTML`、`insertAdjacentHTML` 或动态代码执行；渲染层总预算 2500 行，main/监管顶层 1500 行；以 `scripts/check-kernel.mjs` 为准。
9. 桌面打包：`electron-builder.yml` 必须含 appId/productName、`asar: true`、解包 dist/runtime/node_modules、dmg 与 NSIS；图标与 staging 脚本必须存在。

`scripts/check-knowledge.mjs`：

1. 必须存在 `docs/architecture.md`、`docs/progress.md`、`docs/knowledge/README.md`。
2. 每个 `plugins/*` 必须有 `README.md`（≥200 字符），且包含 `## 用途`、`## 配置`、`## 注册能力`、`## 权限与风险`。
3. 每个 workspace 包的 npm 名称必须出现在知识库文本中（模块级覆盖）。

---

## 5. 双平台验证

CI：`.github/workflows/ci.yml`，`macos-latest` + `windows-latest`，Node 24，`npm ci && npm run verify`；随后各自执行 `npm run package:desktop:<mac|win>` 与 `npm run smoke:installer`。Actions 固定使用 `actions/checkout@v7` 与 `actions/setup-node@v7`（Node 24 运行时）。

Windows 重点检查：

- 路径分隔符与大小写；`scripts/*.mjs` 使用 `node:path`，不要用 `/` 拼接。
- 子进程与终端编码：Node stdout 默认 UTF-8；Shell 工具必须使用 `@once/platform` 的 `buildShellInvocation` / `utf8Env`，并验证 `chcp 65001` 场景。
- 换行：EOL 测试夹具必须二进制写入，避免 Git autocrlf 改写。
- 长任务终止：`killTree` 的父+孙进程树测试在双平台 CI 中真实执行。
- 冒烟通过 `process.execPath` 启动 CLI，不依赖 shell。
- Electron 冒烟使用隐藏窗口并禁用 GPU；Windows 上 `SIGKILL` 映射为终止子进程，重启逻辑与 macOS 共用同一套测试。
- NSIS 静默安装使用 `/S /D=<无空格路径>`，安装后等待 `once.exe` 出现再启动；未签名构建设置 `CSC_IDENTITY_AUTO_DISCOVERY=false`。

本地推进前至少跑一次 `npm run verify`；只在本机通过时，在 [progress.md](../progress.md) 标记 🟡，不要写 ✅。

---

## 6. 验收 → 测试映射

### M0 内核闭环

| 验收点 | 测试 |
| --- | --- |
| 文本 → 工具 → 回灌 → 结束 | `loop.test.ts` 正常闭环 |
| 工具抛异常不中断 turn | `loop.test.ts` 工具异常 |
| 参数 JSON 非法 / schema 失败不执行 | `loop.test.ts` 非法 JSON |
| 白名单外工具拒绝 | `loop.test.ts` 白名单、`dispatch.test.ts` 已卸载 |
| 策略 deny 不进入审批 | `loop.test.ts` deny |
| 审批拒绝 / 超时 / 会话级授权 | `loop.test.ts` 三个审批用例、host 测试 |
| 只读并行、写串行、结果顺序 | `loop.test.ts`、`dispatch.test.ts` 并发上限 |
| 工具超时夺回控制权 | `loop.test.ts` 工具超时 |
| 输出截断 | `loop.test.ts` 截断 |
| 步数上限 | `loop.test.ts` max_steps |
| Provider 异常保留会话 | `loop.test.ts` Provider 异常 |
| 取消并再次提交 | `loop.test.ts` 取消 |
| 并发提交拒绝 | `loop.test.ts` session_busy |
| 事件重放一致 / 半截 turn 修复 | `session.test.ts` |
| 插件暂存/冲突/撤销/暂停 | `registry.test.ts`、`host.test.ts` |
| 事件 seq / 订阅生命周期 | `events.test.ts` |
| CLI 参数与闭环 | `args.test.ts`、smoke |
| 内核零 IO / LOC / 依赖 | `check-kernel.mjs` |
| 知识库同步 | `check-knowledge.mjs` |

### M2-01 插件生命周期与 drain

| 验收点 | 测试 |
| --- | --- |
| 在途操作计数、按类型等待、abort 信号 | `packages/kernel/test/operations.test.ts` |
| Provider 流被插件 abort → turn `aborted` | 同上 |
| 工具被插件 abort → `[aborted]` 回灌，turn 继续 | 同上、`lifecycle.test.ts` |
| 命令被插件 abort → `HarnessError('aborted')` | `operations.test.ts` |
| drain wait 等待在途工具并回灌结果 | `packages/host/test/lifecycle.test.ts` |
| drain 立即拒绝新解析（工具不可见） | 同上 |
| dispose 超时 → 疑似资源泄漏告警并强制撤销 | 同上 |
| dispose 抛错 → 记日志，其他插件不受影响 | 同上 |
| setup 超时后迟到注册被忽略并告警 | 同上 |
| store 有活跃会话默认拒绝；force 先 flush 再关闭 | 同上 |
| `plugins.changed`（active/failed/draining/unloaded）与能力快照 | 同上 |

### M2-10 热插拔验收（architecture §14）

`packages/host/test/m2-acceptance.test.ts` 逐条覆盖：

| # | 场景 | 断言 |
| ---: | --- | --- |
| 1 | 热禁用 tools-shell | 在途 shell wait 完成；下一轮工具列表移除 |
| 2 | 热启用新插件 | 安装后工具立即进入下一轮 schema |
| 3 | 热重载 Provider | 新配置生效；活跃 turn 默认 `plugin_busy`，force 中止 |
| 4 | 策略替换 | 禁用后回落 ask；新策略 deny；历史 durable 事件不变 |
| 5 | 压缩插拔 | 启用产生 compacted；禁用后不再产生；durable 日志不变 |
| 6 | 崩溃隔离 | setup 抛错 → failed/lastError，宿主仍启动 |
| 7 | 无硬依赖 | `inspect()` 发现同伴缺失并结构化降级；其它会话正常 |
| 8 | 存储切换 | 无会话可切换；有会话拒绝；force 后 resume 不可用 |
| 9 | 中断恢复 | 启停插件后 resume 一致；半截 turn 修复为错误结果 |
| 10 | 单写者 | 第二宿主拒绝；JSONL 每行可解析 |

X-03 协议契约测试由 `protocol.test.ts` / `transport.test.ts` / `sessions.test.ts` 覆盖；X-04 由 `official-plugins.test.ts` 与 `sdk.test.ts` 覆盖。

### M2-09 CLI 插件命令

| 验收点 | 测试 / 验证 |
| --- | --- |
| `plugin list/add/remove/enable/disable/reload` 参数与 `--force` | `apps/cli/test/args.test.ts` |
| 无宿主时嵌入式 `plugin list` | `scripts/smoke-cli.mjs` |
| 运行中宿主：disable → list → enable | 本地真实子进程冒烟（serve + plugin 命令） |
| 内置插件标记与协议错误透传 | 同上；协议测试覆盖 |

### M3-01 Electron 薄壳与宿主监管

| 验收点 | 测试 / 验证 |
| --- | --- |
| 宿主运行在独立进程，main 通过 `ready` 握手拿到本机 endpoint | `apps/desktop/test/supervisor.test.ts`、`host-process.test.ts` |
| 宿主崩溃后指数退避重启，连续失败进入 failed | `supervisor.test.ts` |
| 非预期退出清空 endpoint；显式 stop 不触发重启 | `supervisor.test.ts` |
| 渲染层无 Node、CSP、preload 最小面、导航/新窗口拒绝 | `security.test.ts`、`scripts/check-kernel.mjs` |
| 真实宿主：会话提交、JSONL 落盘、`session.resume` | `host-process.test.ts` |
| SIGKILL 宿主后重启、重连、会话恢复 | `host-process.test.ts` |
| 真实 Electron：utilityProcess、渲染层 WS initialize、崩溃重启与重连、退出清理 endpoint | `npm run smoke:desktop` |

### M3-02 对话客户端

| 验收点 | 测试 / 验证 |
| --- | --- |
| 事件折叠与内核一致（user/tool 消息、流式文本、工具结果） | `apps/desktop/test/client-state.test.ts` |
| 按 `seq` 去重；快照覆盖历史与 pendingApproval | 同上 |
| 工具结果按 callId 回填工具卡；实时工具卡追加 | 同上 |
| diff 分色、JSON 格式化、会话标题 | 同上 |
| 渲染层 JSON-RPC：token query、initialize、请求/通知/服务端请求、超时/关闭 | `apps/desktop/test/client-protocol.test.ts` |
| 新建会话 → echo 工具轮次 → 工具卡与最终文本 | `npm run smoke:desktop` |
| 写入触发审批、diff 渲染、允许一次后继续 | 同上 |
| 插件 tab → 选中插件 → 主区域渲染 README → 返回对话 | 同上 |
| 插件 README 汇总为 `plugin-docs.json`，staging 复制进应用 | `scripts/build-plugin-docs.mjs`、`apps/desktop/scripts/stage.mjs` |
| 杀死宿主后重启，会话列表/消息/插件从快照恢复 | 同上 |
| `app://once` 下渲染层无 Node、ES 模块加载正常 | `security.test.ts`、Electron smoke |

### M3-03 桌面打包

| 验收点 | 测试 / 验证 |
| --- | --- |
| 工作区依赖物化为自包含 staging（无 symlink） | `apps/desktop/scripts/stage.mjs`、`npm run package:desktop` |
| appId / productName / 图标 / dmg / NSIS 配置 | `electron-builder.yml`、`scripts/check-kernel.mjs` |
| asar + unpack；utilityProcess 从 `app.asar.unpacked` 启动 | `npm run smoke:packaged` |
| DMG 挂载后直接运行并完成对话 | `npm run smoke:installer`（macOS） |
| NSIS 静默安装后运行并完成对话 | `npm run smoke:installer`（Windows） |
| 退出后 endpoint 清理、重启恢复 | 安装冒烟复用完整 UI smoke |

### M3-05 桌面端到端

| 验收点 | 测试 / 验证 |
| --- | --- |
| 安装后启动（dmg / NSIS） | `npm run smoke:installer`（CI 双平台） |
| 新建会话、提交任务、工具卡与最终文本 | `--smoke` 端到端流程 |
| 审批允许后继续 | 同上（demo_write → 允许一次） |
| 审批拒绝后模型继续、工具卡失败 | 同上（拒绝 → `toolStatuses` 含 error） |
| 第二个会话与列表切换 | 同上（新建、列表点击、消息恢复） |
| 宿主崩溃重启、重连与当前会话恢复 | 同上（SIGKILL → 重启 → 12 条消息快照） |
| 重启后切换到另一个会话 | 同上（resume 第二个会话，4 条消息） |

### M3-06 发布流水线

| 验收点 | 测试 / 验证 |
| --- | --- |
| `v*` tag 触发双平台打包与安装冒烟 | `.github/workflows/release.yml`、静态门禁 |
| tag 版本注入产物与应用版本 | `ONCE_DESKTOP_VERSION=v0.3.0` + staging/electron-builder |
| SHA256SUMS 稳定生成 | `apps/desktop/test/release-scripts.test.ts`、`node scripts/checksums.mjs <dir>` |
| release notes 含安装、签名状态、变更、校验 | `release-scripts.test.ts`、`node scripts/release-notes.mjs v0.3.0 <out> <dir>` |
| draft release 上传 dmg/exe/checksums | `gh release create --draft`（首次真实 tag 运行时验证） |

### M3-04 签名与公证

| 验收点 | 测试 / 验证 |
| --- | --- |
| 证书/公证凭据缺失时前置检查明确报错 | `check-signing-env.mjs mac` / `win` |
| 常规 CI 明确报告 unsigned 降级 | `report:signature`（CI 中非强制） |
| 签名发布要求有效签名与公证 | `release-sign.yml` + `report:signature -- --require-signed` |
| macOS hardened runtime / notarize 配置 | `electron-builder.yml`、`scripts/check-kernel.mjs` |
| 真实签名/公证证据 | **待证书 secrets**；当前只有 unsigned 构建证据 |

### M4-03 进程隔离（sidecar）

| 验收点 | 测试 / 验证 |
| --- | --- |
| 工具/Provider/命令/钩子/事件经子进程代理 | `plugins/sidecar/test/sidecar.test.ts`（真实子进程） |
| 未授予能力在 setup 阶段拒绝 | 同上（`denied-plugin.mjs`） |
| 子进程崩溃只影响该插件调用 | 同上（工具 `die` 退出，返回 `[sidecar_unavailable]`） |
| 卸载等待 shutdown，超时 killTree | 同上 + `revokePlugin` |
| 环境变量白名单与 childConfig 透传 | 同上（配置解析用例） |
| 协议超长消息/非法 JSON | `plugins/sidecar/src/protocol.ts` 行读取器 |

### M4-04 模型摘要压缩

| 验收点 | 测试 / 验证 |
| --- | --- |
| `resolveProvider` 只读解析，卸载后失效 | `packages/kernel/test/registry.test.ts` |
| 摘要输入摊平/截断、流式文本收集 | `plugins/context-budget/test/context-budget.test.ts` |
| 超时/解析失败/空输出回退 undefined | 同上 |
| `model` 模式经当前 Provider 生成摘要并写入 system | 同上 |
| 摘要失败回退提取式，turn 不受影响 | 同上 |
| 同 seq/裁剪点复用缓存，调用预算生效 | 同上 |

### M4-05 审计导出

| 验收点 | 测试 / 验证 |
| --- | --- |
| 默认关闭时不创建目录 | `plugins/audit-export/test/audit.test.ts` |
| redacted 模式导出 durable 事件、默认排除 transient | 同上 |
| metadata 模式不含输入/输出内容 | 同上 |
| 字段名与 Bearer / sk- / 私钥 / GitHub / AKIA 形态脱敏 | 同上 |
| 写入失败只告警一次、dispose 等待队列 | 同上 |
| 官方插件一致性测试 | `packages/plugin-sdk/test/official-plugins.test.ts` |

### M4-06 性能与边界加固

| 验收点 | 测试 / 验证 |
| --- | --- |
| glob/grep 遍历受 `maxScannedFiles` 限制并标注 | `plugins/tools-fs/test/tools-fs.test.ts` |
| grep 正则长度 500、匹配行展示 400 字符 | 同上 |
| UTF-16 BOM 明确报错 | 同上 |
| Windows 长路径经 `toLongPath` 进入 fs 调用 | `packages/platform/test/path.test.ts` + 双平台工具测试 |
| shell stdout+stderr 合计上限 | `plugins/tools-shell/test/tools-shell.test.ts` |
| 多字节字符跨 chunk 不出现 U+FFFD | 同上 |

### M4-01 钥匙串

| 验收点 | 测试 / 验证 |
| --- | --- |
| macOS 写入走 `security -i` stdin，密钥不进 argv | `packages/platform/test/keychain.test.ts` |
| Windows 用 `PasswordVault`，base64 走 stdin 脚本 | 同上（注入 `CommandRunner`） |
| 写入后回读校验；非法名/空值/换行/非 ASCII 结构化报错 | 同上 |
| 真实系统钥匙串往返（macOS / Windows CI） | 同上（`currentPlatform()` 为 darwin/win32 时执行） |
| `${keychain:NAME}` 命中、缺失回退 env 并告警、不可用降级、缓存 | `packages/host/test/config.test.ts` |
| `once keychain set/get/delete` 参数与非法输入 | `apps/cli/test/args.test.ts` |
| `config.get` 凭据字段脱敏 | `packages/protocol/test/protocol.test.ts` |

### M2-08 MCP Bridge

| 验收点 | 测试 |
| --- | --- |
| initialize / tools.list / tools.call 闭环 | `plugins/mcp-bridge/test/mcp.test.ts` |
| readonly/destructive 注解与 risk 映射 | 同上 |
| 文本、图片、resource、isError 结果映射 | 同上 |
| 卸载关闭 stdin + killTree，子进程退出 | 同上 |
| reload 重新 spawn，旧 pid 退出 | 同上 |
| MCP 工具经 Host dispatch 触发审批并回灌结果 | 同上 |
| 缺少 command setup 失败 | 同上 |

### M2-07 Plugin SDK 与一致性测试

| 验收点 | 测试 |
| --- | --- |
| `createTestKernel` 默认 Provider、工具/钩子注入、loadPlugin | `packages/plugin-sdk/test/sdk.test.ts` |
| 一致性测试全通过（清单/setup/钩子取消/dispose/卸载/冲突） | 同上 |
| setup 冲突报告失败 | 同上 |
| 清单 apiVersion 不兼容报告失败 | 同上 |

### M2-06 配置信任与安装边界

| 验收点 | 测试 |
| --- | --- |
| npm 参数数组安装、lockfile、安装后激活 | `packages/host/test/install.test.ts` |
| 删除用户插件；内置插件不可删 | 同上 |
| 非法安装说明符不调用 npm | 同上 |
| `config.set` 更新 model / pluginsConfig 与 requiresReload | `packages/host/test/hotplug.test.ts`、`packages/protocol/test/protocol.test.ts` |
| 协议 `plugin.install/remove` 成功路径与 `builtin` 标记 | `packages/protocol/test/protocol.test.ts` |

### M2-05 会话订阅与审批路由

| 验收点 | 测试 |
| --- | --- |
| session.create/subscribe 快照、seq、事件只推订阅者 | `packages/protocol/test/sessions.test.ts` |
| turn.submit 返回 turnId、turn.cancel → aborted | 同上 |
| session.unsubscribe 后停止推送 | 同上 |
| tools.list / command.invoke | 同上 |
| 多客户端审批首响获胜、其余 `approval.cancelled` | 同上 |
| 无 approval 客户端 / 全部断开 → 拒绝且 turn 继续 | 同上 |
| 后订阅客户端快照含 `pendingApproval` 并可响应 | 同上 |
| WS 上 `approval.request` → 客户端回包 → turn 继续 | `packages/protocol/test/transport.test.ts` |

### M2-04 WS 守护进程与 attach

| 验收点 | 测试 / 验证 |
| --- | --- |
| endpoint 写入/读取、0600、关闭删除 | `packages/protocol/test/transport.test.ts` |
| token 缺失/错误在握手拒绝 | 同上 |
| 本机 Origin 允许、外部 Origin 拒绝 | 同上 |
| initialize + plugin.* 经 WS 可用 | 同上 |
| `plugins.changed` 推送 | 同上 |
| 同一数据目录第二个宿主被拒绝 | 同上 |
| CLI `serve` / `attach` 参数 | `apps/cli/test/args.test.ts` |
| CLI 真实子进程 serve → attach | 本地冒烟（CI 由协议传输测试覆盖） |

### M2-03 插件管理协议

| 验收点 | 测试 |
| --- | --- |
| `initialize` 版本/服务端/插件/能力快照 | `packages/protocol/test/protocol.test.ts` |
| 未初始化拦截、版本不匹配、重复初始化 | 同上 |
| admin 门禁（plugin.list 可用，管理方法拒绝） | 同上 |
| plugin.disable/enable/reload 与未知插件 | 同上 |
| install/remove/config.set 结构化未支持错误 | 同上 |
| `plugins.changed` JSON-RPC 通知 | 同上 |
| 非法信封、未知方法、通知不回包 | 同上 |

### M2-02 热启停与 reload

| 验收点 | 测试 |
| --- | --- |
| disable 卸载后能力立即消失，enable 重新 setup | `packages/host/test/hotplug.test.ts` |
| reload 后下一轮使用新注册能力 | 同上 |
| 活跃 turn 中 reload 默认 `plugin_busy` | 同上 |
| force reload 中止活跃 turn（`aborted`）后重载 | 同上 |
| 入口文件 mtime 变化后 reload 加载新代码 | 同上 |
| store reload 无会话重 init；有会话默认拒绝、force 可重载 | 同上 |
| reload setup 失败标记 failed，其他插件不受影响 | 同上 |
| 未知插件 enable/reload 明确报错 | 同上 |

### M1-10 Host 配置与装载

| 验收点 | 测试 |
| --- | --- |
| 用户 < 项目 < CLI 优先级 | `packages/host/test/config.test.ts` |
| 项目只能收紧插件、忽略新包/路径/pluginsConfig | 同上 |
| env 插值、缺失变量、错误类型 | 同上 |
| semver 范围 | `version.test.ts` |
| 本地/裸包加载与 manifest 各失败分支 | `plugin-loader.test.ts` |
| durable 落盘、flush、resume、继续对话 | `host-store.test.ts` |
| 双写者拒绝、store 不一致退化 | 同上 |
| setup 隔离、审批桥、close 顺序 | `host.test.ts` |

### M1-02 / M1-03 Provider / M1-08 上下文预算 / M1-12 端到端

| 验收点 | 测试 |
| --- | --- |
| Anthropic 文本/工具/推理/usage/错误/abort | `plugins/provider-anthropic/test/anthropic.test.ts` |
| OpenAI 文本/工具/翻译/本地网关/错误/abort | `plugins/provider-openai/test/openai.test.ts` |
| 阈值压缩、工具成对、缓存、日志不变 | `plugins/context-budget/test/context-budget.test.ts` |
| 真实文件工具读→改→Shell 跑测试 | `packages/host/test/e2e.test.ts` |
| 审批拒绝后继续 | 同上 |
| 截断 JSONL 后的半截 turn 修复 | 同上 |
| 缺少工具插件降级不崩溃 | 同上 |
| 压缩视图 + JSONL 恢复 | 同上 |

### M1-07 默认提示词 / M1-11 CLI

| 验收点 | 测试 |
| --- | --- |
| 系统段、cwd、平台注入且不进入消息历史 | `plugins/prompt-default/test/prompt.test.ts` |
| 移除提示词插件后循环正常 | 同上 |
| CLI 参数（chat/run/session/list/resume/plugin/data-dir） | `apps/cli/test/args.test.ts` |
| 默认发行版 + 真实 store 闭环 | `scripts/smoke-cli.mjs` |
| session list / resume 继续对话 | 同上 |

### M1-05 Shell 工具 / M1-06 默认策略

| 验收点 | 测试 |
| --- | --- |
| 真实命令执行、stdout/stderr、UTF-8 | `plugins/tools-shell/test/tools-shell.test.ts` |
| 非零退出码（含 PowerShell 映射） | 同上 |
| 超时终止与快速返回 | 同上 |
| cwd 子目录与逃逸拒绝 | 同上 |
| 输出截断、注解与插件注册 | 同上 |
| 只读/写入/破坏性判定 | `plugins/policy-default/test/policy.test.ts` |
| 高危命令在三种模式都拒绝 | 同上 |
| 会话授权按 sessionId 隔离 | 同上 |

### M1-04 文件工具

| 验收点 | 测试 |
| --- | --- |
| read UTF-8 / offset / limit / 二进制 / 大小上限 | `plugins/tools-fs/test/tools-fs.test.ts` |
| 路径词法逃逸与符号链接逃逸 | 同上 |
| write 创建、CRLF/BOM 保留、diff preview | 同上 |
| edit 唯一匹配 / replace_all / EOL | 同上 |
| glob ** 与依赖目录跳过、结果上限 | 同上 |
| grep 行匹配 / glob 过滤 / 大小写 / 二进制 | 同上 |
| 注解与插件注册 | 同上 |

### M1-09 JSONL 存储

| 验收点 | 测试 |
| --- | --- |
| append/load/list 往返与 summary | `plugins/store-jsonl/test/store.test.ts` |
| 单写者拒绝、关闭释放 | 同上 |
| stale lock 接管 | 同上 |
| 崩溃半行被忽略 | 同上 |
| 并发 append 不交错 | 同上 |
| 插件卸载 flush + 释放锁 | 同上 |
| store.load → 内核重放恢复 | 同上 |

### M1-01 platform

| 验收点 | 测试 |
| --- | --- |
| macOS SHELL 优先与 zsh/bash/sh 回退 | `packages/platform/test/shell.test.ts` |
| Windows pwsh → powershell → cmd 回退、PATH/PATHEXT | 同上 |
| UTF-8 命令前缀（cmd / powershell / POSIX） | 同上 |
| 父进程 + 孙进程树终止 | `packages/platform/test/kill.test.ts`（真实子进程，Unix 进程组 / Windows taskkill） |
| 已退出/无效 pid 的清理语义 | 同上 |
| 根内路径与词法逃逸 | `packages/platform/test/path.test.ts` |
| 长路径、UNC、已前缀、相对路径 | 同上 |
| EOL 检测/规范化/保留 | `packages/platform/test/eol-encoding.test.ts` |
| 严格/宽容 UTF-8 解码与环境 | 同上 |

---

## 7. 新增能力的测试要求

- **内核改动**：正常路径 + 至少一个失败/取消路径；涉及聚合/顺序的必须断言顺序。
- **插件**：setup 成功/失败、正常/错误调用、卸载后不再收到调用、dispose 幂等。
- **宿主/传输**：插件失败隔离、审批路由、断线与恢复。
- **跨平台行为**：macOS 与 Windows 各跑一次，测试内不得依赖交互 shell 或管理员权限。
- **契约变更**：先更新 architecture.md，再补测试，再更新知识库与 progress。

提交前：

```bash
npm run verify
git diff -- docs/       # 确认契约/知识库/进度同步
```
