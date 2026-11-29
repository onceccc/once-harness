# 安全清单（X-05）

适用范围：M1–M3-01 当前实现。每项都指向可执行证据；无法用测试证明的残留风险单独列出。

---

## 1. 边界与权限

| 项目 | 约束 | 证据 |
| --- | --- | --- |
| 项目配置不可引入代码 | 项目 `.once/config.json` 只能收紧插件子集、选择已声明 store、覆盖 model/limits；本地路径/未声明插件/`pluginsConfig` 被忽略 | `packages/host/test/config.test.ts`、`host.test.ts`（信任边界） |
| 宿主只能装载声明过的插件 | manifest 校验 `apiVersion` / `main` / `platforms` / `requires`；setup 超时、异常、冲突都只让该插件失败 | `packages/host/test/plugin-loader.test.ts`、`host.test.ts` |
| 用户安装目录 | 只接受 npm 包说明符；以参数数组调用 npm；lockfile 固定；拒绝本地路径/URL/git/shell 元字符 | `packages/host/test/install.test.ts` |
| 内置插件不可删 | `plugin.remove` 对内置插件返回 `plugin_builtin`；只能停用 | `packages/host/test/install.test.ts`、`packages/protocol/test/protocol.test.ts` |
| admin 能力 | `plugin.*`、`config.set` 要求连接在 `initialize` 中声明 `admin`；未声明返回 `admin_required` | `packages/protocol/test/protocol.test.ts` |
| 单写者 | 每个数据目录只允许一个 store 写者与一个 endpoint 宿主；stale pid / 锁自动接管 | `plugins/store-jsonl/test/store.test.ts`、`packages/protocol/test/transport.test.ts`、`packages/host/test/m2-acceptance.test.ts` #10 |

## 2. 审批与工具执行

| 项目 | 约束 | 证据 |
| --- | --- | --- |
| 审批不可绕过 | 没有策略时内核默认 `ask`；审批缺失/超时/客户端断开都按拒绝处理；`tool.before` 异常 fail-closed | `packages/kernel/test/loop.test.ts`、`dispatch.test.ts`、`packages/protocol/test/sessions.test.ts` |
| 多客户端审批 | 首响获胜；其余客户端收到 `approval.cancelled`；无合格客户端即拒绝 | `packages/protocol/test/sessions.test.ts` |
| MCP 同一路径 | MCP 工具注册为普通 Tool，经内核校验、权限、审批、超时与审计 | `plugins/mcp-bridge/test/mcp.test.ts` |
| 非交互模式不是旁路 | `policy-default` 在 `tool.before` 直接 allow/deny，仍产生 `tool.decided` 事件 | `plugins/policy-default/test/policy.test.ts` |

## 3. 网络与凭据

| 项目 | 约束 | 证据 |
| --- | --- | --- |
| 只监听本机 | WS 服务绑定 `127.0.0.1`，默认随机端口 | `packages/protocol/src/ws.ts`、`test/transport.test.ts` |
| token 与 Origin | 随机 token（Bearer / `X-Once-Token` / query）；Origin 仅本机 http(s)、`file:`、`app://once`、`null`；常量时间比较 | `packages/protocol/test/transport.test.ts` |
| endpoint 文件 | `<dataDir>/run/host.json` 权限 0600（Windows 尝试收紧）；只删除 token 匹配的文件 | `packages/protocol/src/endpoint.ts`、`test/transport.test.ts` |
| token 可见范围 | 只存在于宿主内存、启动输出、0600 endpoint 与 preload 提供给本地渲染层的快照；不写入会话日志 | `packages/protocol`、`apps/desktop/src/host-main.ts` |
| 凭据不落日志 | Provider 错误信息不回显 API key；API key 只放请求头，不写入事件/日志 | `plugins/provider-anthropic/test/anthropic.test.ts`、`provider-openai/test/openai.test.ts`（错误不泄露 key） |
| 系统钥匙串 | `${keychain:NAME}` 由宿主经 `@once/platform` 读取 macOS Keychain / Windows Credential Manager；缺失回退 env 并告警，从不打印值 | `packages/platform/test/keychain.test.ts`、`packages/host/test/config.test.ts` |
| 密钥不进 argv | macOS 写入走 `security -i` 的 stdin；Windows 把 base64 放进 PowerShell stdin 脚本；写入后回读校验 | `packages/platform/test/keychain.test.ts`（断言 argv 不含密钥） |
| 协议不泄露配置密钥 | `config.get` 对 `apiKey`/`token`/`secret`/`password`/`credential` 递归返回 `[redacted]`，admin 客户端也拿不到解析后的值 | `packages/protocol/test/protocol.test.ts` |
| 审计导出 | 默认关闭；目录 0700、文件 0600；字段名与常见凭据形态脱敏；只写本地、不发网络；审计文件仍按敏感数据管理 | `plugins/audit-export/test/audit.test.ts`、`knowledge/modules/audit-export.md` |

## 4. 桌面渲染层（M3-01）

| 项目 | 约束 | 证据 |
| --- | --- | --- |
| 无 Node | `nodeIntegration:false`、`contextIsolation:true`、`sandbox:true`、无 webview | `apps/desktop/test/security.test.ts`、Electron smoke |
| 加载协议 | 渲染层使用 `app://once`，只服务 `renderer/`、`dist/client/`、`/plugin-docs.json` 与内置 `/ui-plugins/<id>/...`；目录穿越 403，其余 404 | `apps/desktop/src/launcher/app-protocol.ts`、Electron smoke |
| CSP | `default-src 'none'`；脚本/样式仅 `'self'`；`connect-src` 仅同源静态文档与本机 WS；无内联脚本 | `apps/desktop/test/security.test.ts`、`scripts/check-kernel.mjs` |
| preload 最小面 | 只暴露 `bootstrap()`、`onHostState()` 与受校验的 `configureProvider()`；不暴露 `ipcRenderer` 或通用 invoke | `apps/desktop/test/security.test.ts`、静态门禁 |
| 应用内配置密钥 | main 校验 IPC 发送者、Provider 白名单、ASCII 字符集与 Base URL；Key 只进系统钥匙串，配置仅写 `${keychain:NAME}`（0600，临时文件 + rename），错误与日志不回显 Key | `apps/desktop/test/provider-setup.test.ts` |
| 导航与新窗口 | 拒绝 `window.open`；只允许 `file:` / `app://once` 导航；权限请求一律拒绝 | `apps/desktop/test/security.test.ts` |
| 模型输出渲染 | 所有消息、工具参数/结果与 diff 只经 `textContent`；门禁禁止 `innerHTML`/`insertAdjacentHTML`/`eval` | `scripts/check-kernel.mjs`、`plugins/ui-default/src` |
| 渲染客户端 | 不导入 `node:`/`electron`、不使用 `process.`；JSON-RPC 客户端只走 WebSocket | `apps/desktop/test/client-protocol.test.ts`、静态门禁 |
| UI workbench（Phase 1） | 只加载内置白名单 `@once/plugin-ui-default`；资产从应用内 `node_modules` 经 `/ui-plugins/` 提供，不扫描用户目录、不加载第三方 UI 代码；workbench 只消费 `UiState` / 调用 `UiActions`，不接触 endpoint token 或 admin | `apps/desktop/src/client/ui/registry.ts`、`apps/desktop/src/launcher/builtin-ui-plugins.ts`、`plugins/ui-default`、`apps/desktop/test/client-ui.test.ts` |
| 同上下文信任 | 同页面 UI 代码拥有页面全部权限：可读 DOM、调用 `window.once.bootstrap()` 取 token、自声明 admin/approval，并可借 `configureProvider` 改写网关。第三方 UI 必须隔离，不能直接 import 进主页面 | [architecture.md §5.9](../architecture.md#59-客户端-ui-插件平面phase-1仅内置-workbench)、[ui-host.md](ui-host.md) |
| 宿主监管 | 只接受本机回环 endpoint；崩溃重启带退避与失败上限 | `apps/desktop/test/supervisor.test.ts` |

## 5. 残留风险

- **插件代码与宿主同权限**：默认插件在宿主进程内运行，没有沙箱；安装第三方插件等于信任其作者。
- **sidecar 不是安全沙箱**：M4-03 的 `@once/plugin-sidecar` 把插件放进子进程，只继承过滤后的环境变量（PATH/HOME/TEMP 等白名单 + 显式 `env`），崩溃与资源占用被隔离；但子进程仍有完整 Node 权限（文件/网络/子进程），不可信代码仍然不应运行。
- **项目配置仍可能影响运行时**：项目配置只能收紧，但配置内容本身可能影响工具行为；clone 后运行前应检查 `.once/config.json`。
- **MCP Server 不是安全沙箱**：MCP Bridge 复用审批路径，但 Server 自身的网络与文件访问不受限制。
- **钥匙串不是万能的**：条目只接受可打印 ASCII；macOS 通过 `/usr/bin/security` 读写，Windows 依赖当前用户的 `PasswordVault`（服务账户/无会话环境可能不可用，此时回退 env 并告警）；解析后的密钥仍在宿主内存与插件配置对象中，插件不得转存或打印。
- **崩溃窗口**：工具已产生副作用但 `tool.completed` 未落盘时，恢复后视为未执行；写工具应尽量幂等（architecture §7.3）。
- **当前发布产物未签名/公证**：签名流水线与验证已实现（M3-04），但证书 secrets 尚未配置；常规 CI 产物是 unsigned 降级构建，用户需自行放行。配置证书后 `release-sign.yml` 会强制签名与公证。
