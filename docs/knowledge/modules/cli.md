# CLI 模块（`@once/cli`）

CLI 是宿主入口与协议客户端：加载配置、装配默认发行版、提交 turn、渲染事件、响应审批、列出/恢复会话。

- 源码：`apps/cli/src`
- 入口：`dist/main.js`（`once` bin）
- 体量预算：≤ 900 行（当前 868 行）
- 状态：M1-11 + M2-04 + M2-09 + M4-01 已实现；`serve` / `attach` / `plugin` / `keychain` 命令均可用

---

## 1. 命令与选项

```text
once chat [options]
once run "<task>" [options]
once session list [options]
once session resume <id> ["<task>"] [options]
once serve [--port <n>] [options]
once attach <url> [--token <token>] [options]
once plugin list
once plugin add <spec>
once plugin remove <id>
once plugin enable <id>
once plugin disable <id> [--force]
once plugin reload <id> [--force]
once keychain set|get|delete <NAME>
once --help | -h
once --version | -v
```

| 选项 | 作用 |
| --- | --- |
| `--yes` / `-y` | 默认策略切到 `allow`；高危命令与 destructive 仍拒绝，内核无旁路 |
| `--model <id>` | 覆盖模型，默认 `mock/scripted` |
| `--cwd <path>` | 工作目录，默认当前目录 |
| `--data-dir <path>` | 数据目录，默认 `~/.once` |
| `--session <id>` | 新建会话使用指定 id（便于脚本化） |
| `--plugin <path>` | 额外本地插件，可重复；参与 manifest 校验 |
| `--port <n>` | 仅 `serve`：监听端口，0（默认）表示随机 |
| `--token <token>` | 仅 `attach`：握手 token；缺省读取数据目录的 `run/host.json` |
| `--force` | 仅 `plugin disable/reload`：强制中止活跃 turn / store 会话限制 |
| `--no-config` | 不读取 `~/.once/config.json` 与 `<cwd>/.once/config.json` |
| `--model=value` 等 | 等号形式等价 |

`run` 的多个位置参数合并为任务文本；`session resume` 的第三个及之后参数合并为可选任务文本。

### serve / attach（M2-04）

- `once serve` 启动内嵌宿主 + WS 守护进程，监听 `127.0.0.1`（默认随机端口），写入 `<data-dir>/run/host.json`，并输出 URL、token、endpoint。
- `once attach <url>` **不启动内嵌宿主**，只作为协议客户端连接；token 可显式传入，否则读取 `host.json`。
- attach 完成 `initialize`（admin 能力）后打印服务端/插件/能力快照，并持续打印 `plugins.changed`；Ctrl+C 退出。
- 同一数据目录已有存活宿主时，`serve` 因 endpoint 锁或 store 写锁拒绝启动。
- `serve` 的审批由协议 Hub 路由给订阅会话且声明 `approval` 的客户端；没有客户端时按拒绝处理。
- 会话订阅、远程 turn 与审批路由已在协议层可用（M2-05）；CLI 的交互式远程会话/审批界面留到桌面客户端（M3）。

### keychain 命令（M4-01）

- `once keychain set <NAME>`：TTY 下隐藏输入，管道下读整个 stdin（`echo -n KEY | once keychain set NAME`）；写入 macOS Keychain / Windows Credential Manager（服务名 `once-harness`）。
- `once keychain get <NAME>`：密钥输出到 stdout，未找到时退出码 1。
- `once keychain delete <NAME>`：条目不存在时输出提示，不视为失败。
- 密钥不会出现在进程参数、shell 历史或日志里；条目只接受可打印 ASCII。
- 配置中用 `${keychain:NAME}` 引用；宿主缺失时回退同名 env 并告警。实现见 `apps/cli/src/keychain.ts` 与 `@once/platform` 的 `keychain.ts`。

### plugin 命令（M2-09）

- 先读取 `<data-dir>/run/host.json` 并连接运行中的宿主（admin 能力）；连接失败才启动一次性嵌入式宿主。
- `list`：输出 `state<TAB>id<TAB>builtin<TAB>lastError?`。
- `add <spec>`：只接受 npm 包说明符；运行中宿主安装后立即激活；嵌入式宿主安装后进程退出，包保留在 `<data-dir>/plugins`。
- `remove <id>`：内置插件拒绝；运行中宿主会先 drain 再 npm uninstall。
- `enable/disable/reload`：语义与协议一致；`--force` 传给宿主（活跃 turn / store 会话特例）。
- 一次性嵌入式宿主中的 enable/disable 不会跨进程持久化；需要持久启停时请使用运行中的 `once serve` 或配置文件。

---

## 2. 默认发行版

CLI 通过 `HostOptions.defaults` 提供内置默认层（低于用户配置）：

```ts
{
  model: 'mock/scripted',
  plugins: [
    '@once/plugin-provider-anthropic',
    '@once/plugin-provider-openai',
    '@once/plugin-prompt-default',
    '@once/plugin-tools-fs',
    '@once/plugin-tools-shell',
    '@once/plugin-policy-default',
    '@once/plugin-context-budget',
    '@once/plugin-store-jsonl',
  ],
  store: '@once/plugin-store-jsonl',
  pluginsConfig: { '@once/plugin-policy-default': { mode: 'ask' } },
}
```

- 插件通过宿主 ESM 装载，校验 `package.json.harness`。
- 额外以内联对象装载 mock Provider 与演示工具（`echo` / `demo_write`），因为真实 Provider 属于 M1-02 / M1-03。
- 用户配置的 `plugins` 会替换默认插件集；项目配置只能收紧。
- `--yes` 只覆盖策略插件 mode；`--plugin` 以显式 CLI 路径传入。
- 会话持久化到 `<data-dir>/sessions`；store 锁冲突时 CLI 启动失败并提示。

---

## 3. 运行流程

```text
parseArgs
  → createHost({ defaults, config: CLI 覆盖, configFiles, plugins: [mock, demo tools], pluginSpecs, approve, onEvent })
       → createSession / resumeSession
            → chat / run / session list / session resume
```

- 配置默认启用：用户 `~/.once/config.json` < 项目 `.once/config.json` < CLI 覆盖。
- `--no-config` 用于脚本/冒烟与隔离环境。
- `SIGINT`：`serve` → 停止监听；有活跃 turn → cancel；空闲 → 关闭宿主/连接，退出码 130。
- 每次退出都 `host.close()`：先 flush 事件，再卸载插件（store 释放锁）。
- `serve` 退出顺序：关闭 WS 服务并删除自己的 endpoint → 关闭宿主；`attach` 退出只关闭客户端连接。

---

## 4. 会话列表与恢复

```text
$ once session list
ID              UPDATED                     MODEL              CWD
sess-1          2026-11-29T...Z             mock/scripted      /work
```

- 需要可用 store；否则明确报错并退出 1。
- `once session resume <id>` 打印最近 12 条消息摘要（省略更早消息）后进入 chat。
- `once session resume <id> "<task>"` 打印历史后执行一次 turn 并退出，便于脚本化验证。
- 恢复使用 `store.load` → `harness.replaySession`：内核折叠事件、修复半截 turn，seq 继续递增。
- 默认沿用 `session.created` 的 model，可用 `--model` 覆盖。

---

## 5. 审批与渲染

- 审批走 `createTerminalApprover`：`y` 本次 / `s` 本会话 / 其它拒绝；非 TTY 直接拒绝。
- 写工具 `preview()` 提供统一 diff，审批界面逐行展示。
- 渲染器消费事件：`text.delta` 流式文本；`tool_call.start` / `tool.completed` 工具卡片；`turn.finished` 原因与错误。
- stdout 只输出渲染与命令结果；宿主日志走 stderr。

退出码：0 stop / 1 error / 2 参数错误 / 130 取消。

---

## 6. 测试

- `apps/cli/test/args.test.ts`：命令、选项、插件重复、session / keychain 子命令、非法输入。
- `scripts/smoke-cli.mjs`（真实子进程 + 临时数据目录）：
  1. `run hello` 闭环；
  2. `--yes` 写入放行；
  3. `session list` 能看到会话；
  4. `session resume <id> "hello again"` 恢复历史并继续对话。

双平台 CI 执行；`--no-config --data-dir <temp>` 保证不读取用户配置、不污染真实数据目录。

---

## 7. M1 限制

- 默认 model 仍是 `mock/scripted`；Anthropic/OpenAI Provider 已随默认发行版装载，配置密钥后用 `--model anthropic/<id>` 或 `openai/<id>` 即可切换。
- mock Provider 只调用 `echo` / `demo_write`；真实工具驱动由 M1-12 端到端测试（脚本化 Provider）覆盖，真实模型实跑待密钥。
- `serve` / `attach` / `json-rpc` / `plugin` 管理命令属于 M2。
- 不支持在 chat 中切换 model/插件；修改配置后需重启（M2 reload）。
- 桌面客户端不复用本 CLI 渲染器（M3）。
