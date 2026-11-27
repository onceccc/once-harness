# 模块：platform

路径：`packages/platform/src`
定位：全系统唯一的平台差异收口点。

---

## 1. 文件职责

| 文件 | 职责 |
|---|---|
| `shell.ts` | 探测可用 Shell，产出 `ShellDescriptor` |
| `kill.ts` | 按进程树终止（而非仅杀直接子进程） |
| `eol.ts` | 检测与还原换行符 |
| `path.ts` | 路径解析、越界判断、正斜杠归一 |
| `encoding.ts` | 子进程 UTF-8 环境构造 |

---

## 2. 平台差异矩阵

| 维度 | macOS | Windows | 实现位置 |
|---|---|---|---|
| Shell | `/bin/zsh -lc` | 优先 `pwsh`，回退 `powershell.exe` | `shell.ts` |
| 登录环境 | `-lc` 加载用户 PATH | `-NoProfile -NonInteractive` | `shell.ts` |
| 进程树终止 | `kill(-pgid)` | `taskkill /T /F` | `kill.ts` |
| 换行符 | 通常 LF | 通常 CRLF | `eol.ts` |
| 默认编码 | UTF-8 | 控制台可能 GBK/CP936 | `encoding.ts` |
| 路径大小写 | 敏感 | 不敏感 | `path.ts` |

---

## 3. 坑位清单（每条都带触发条件）

| 坑 | 触发条件 | 后果 | 规避 |
|---|---|---|---|
| 孙进程残留 | 执行 `npm test` 这类会再 fork 的命令，且 spawn 未加 `detached: true` | 端口被占用、CPU 空转，用户以为命令没停 | `bash.ts` 必须 `detached: true`；终止走 `killTree` |
| 误杀父进程组 | 未 `detached` 却调用 `process.kill(-pid)` | 可能干掉 IDE 或 CLI 自身 | 同上，两者必须配对使用 |
| Windows 无进程组概念 | 直接移植 POSIX 逻辑 | `kill(-pid)` 在 Windows 行为不可预期 | 走 `killTree`，内部按平台分支 |
| 整文件 diff 爆炸 | 编辑 CRLF 文件时按 LF 写回 | 改一行显示全文件改动，代码评审无法进行 | 写回前 `detectEol` + `applyEol` |
| 编辑匹配永远失败 | 模型给的 `old_string` 是 LF，文件是 CRLF | `edit_file` 报「未找到」，模型反复重试 | 匹配前统一 `toLf`（见 `tools-builtin/edit.ts`） |
| 输出乱码 | Windows 下执行 python/go，控制台代码页非 UTF-8 | 内核收到乱码，模型无法理解 | `buildChildEnv` 强制 UTF-8 + `wrapForUtf8` 切代码页 |
| **stdout 完全为空** | 给 pwsh 加 `[Console]::OutputEncoding=...` 前缀 | 命令有退出码但没有任何输出（CI 实测） | pwsh 默认 UTF-8，**不要包装**；只对 `powershell`(5.1) 和 `cmd` 包装 |
| 路径越界误判 | Windows 下比较 `C:\Repo` 与 `c:\repo\x` | 合法路径被判为越界，工具随机失败 | `isInside` 在 Windows 下先转小写 |
| 找不到 zsh | 目标是 macOS 但镜像/容器里没有 zsh | 启动失败 | 当前硬编码 `/bin/zsh`，如遇缺失需回退 `/bin/bash`（已知限制） |

---

## 4. 关键实现说明

### 4.1 为什么用 `-lc` 而不是 `-c`

`-l` 让 shell 以登录模式启动，从而加载 `~/.zprofile`、`~/.zshrc` 等文件，拿到与用户终端一致的 `PATH`。
不加 `-l` 时，用户通过 nvm/asdf 安装的 node、pnpm 等命令可能不在 `PATH` 中，导致「终端能跑，harness 跑不了」。

代价：每次执行多一次 profile 加载开销（约几十到几百毫秒）。对交互式任务可接受。

### 4.2 `killTree` 的平台分支

- POSIX：`process.kill(-pid)` 打整个进程组；失败则回退单进程。
- Windows：`taskkill /pid <pid> /T /F`，`/T` 表示连同子进程。

`isAlive(pid)` 用信号 0 探测，用于超时后确认清理是否生效。

### 4.3 `detectFileEol` 只读前 8KB

大文件全量读取只为判断换行风格是浪费。换行风格在文件头部即可确定，因此只读前 8KB。

---

## 5. 可测性边界（在 macOS 上能验证到什么程度）

本模块已做**平台可注入**改造：所有依赖 `process.platform` 的判断都接受 `platform` 参数
（`isInside`、`killTree`、`wrapForUtf8`、`resolveToolPath`、`detectShell`）。
路径处理按目标平台选择 `path.win32` 或 `path.posix`，而不是全局 `path`。

因此 Windows 分支的**逻辑**可以在 macOS 上真实执行，而不只是「写了没跑」。

| 能力 | macOS 上能验证 | 仍然不能验证 |
|---|---|---|
| Shell 探测 | pwsh → powershell 回退链、参数构造、`.exe` 扩展名匹配 | PowerShell 是否真能执行命令 |
| 路径语义 | 大小写不敏感、盘符、同名前缀陷阱、越界判断 | 真实文件系统的大小写行为 |
| 换行符 | CRLF/LF 检测与还原、工具层保留 | 无（纯字符串，已完全覆盖） |
| 编码 | UTF-8 环境变量、代码页前缀字符串 | 控制台是否真的切换了代码页 |
| 进程终止 | 参数构造、无效 pid、错误分支 | `taskkill` 是否真的杀掉整棵进程树 |

**结论**：约七成的平台差异逻辑可以本地回归，剩下三成必须在真机或 CI 上验证。

### 5.1 补齐剩余三成的可行路径

| 方式 | 成本 | 覆盖度 |
|---|---|---|
| GitHub Actions `windows-latest` | 零（已配置 `.github/workflows/ci.yml`，但从未运行） | 全覆盖 |
| macOS 装 PowerShell Core（`brew install powershell`） | 低 | 可测真实 pwsh 执行与参数转义 |
| 虚拟机 / Parallels | 高 | 全覆盖 |

**注意**：CI 文件存在不等于验证过。在它真正跑通一次之前，Windows 列只能记为「无证据」。

---

## 6. 扩展：如何支持新平台

1. 在 `shell.ts` 的 `detectShell` 增加分支，返回正确的 `ShellDescriptor`。
2. 在 `kill.ts` 增加进程树终止方式。
3. 在 `eol.ts` / `encoding.ts` 确认默认值是否适用。
4. 在 `path.ts` 的 `normalizeForCompare` 确认大小写敏感性。
5. 在本文件第 2 节矩阵补一行，第 3 节补新增坑位。

**注意**：需求文档 R-5 已决策本期不支持 Linux。若后续要加，除上述步骤外还需重新评估：
- `inotify` 的 `max_user_watches` 默认值（大仓库下会失效）。
- 系统钥匙串（`libsecret`）在部分发行版缺失，与 R-6 的「钥匙串优先」策略冲突，可能需要环境变量回退。
