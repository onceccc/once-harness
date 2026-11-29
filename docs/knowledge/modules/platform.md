# 平台模块（`@once/platform`）

所有 macOS / Windows 差异必须收敛在这里。其它包（包括插件）禁止读取 `process.platform`，禁止硬编码 `bash`、`/bin/sh`、`cmd.exe`。

- 源码：`packages/platform/src`
- 预算：≤ 650 行（当前 554 行），只使用 `node:*`
- 状态：M1-01 已实现；M4-01 增加系统钥匙串
- 门禁：`scripts/check-kernel.mjs` 扫描除本包外的所有 `src`，出现 `process.platform` 即失败；`process.platform` 仅允许出现在 [platform.ts](../../../packages/platform/src/platform.ts)

---

## 1. 源文件地图

| 文件 | 职责 |
| --- | --- |
| `platform.ts` | `currentPlatform()` / `isWindows()` / `SupportedPlatform`；唯一读取 `process.platform` 的位置 |
| `shell.ts` | `detectShell`、`findExecutable`、`buildShellInvocation`、`utf8ShellCommand` |
| `kill.ts` | `killTree`、`isProcessAlive`；POSIX 进程组 / Windows `taskkill /T /F` |
| `path.ts` | `resolveWithin`（词法逃逸防护）、`toLongPath`（Windows `\\?\`） |
| `eol.ts` | `detectEol` / `normalizeToEol` / `preserveEol` |
| `encoding.ts` | 严格/宽容 UTF-8 解码、`encodeUtf8`、`utf8Env` |
| `keychain.ts` | `keychainGet/Set/Delete`、`KeychainError`、`CommandRunner` 注入点；macOS `security` / Windows `PasswordVault` |

---

## 2. Shell 探测

```ts
import { detectShell, buildShellInvocation } from '@once/platform';

const shell = detectShell();
// macOS: kind 'zsh'/'bash'/'sh'，args = ['-lc', command]
// Windows: pwsh → powershell → cmd

const invocation = buildShellInvocation(shell, 'pnpm test');
// { path, args, command }
```

### 选择顺序

| 平台 | 顺序 |
| --- | --- |
| macOS / 其它 POSIX | `$SHELL`（仅 zsh/bash/sh）→ `zsh` → `bash` → `sh` → `/bin/sh` |
| Windows | `pwsh` → `powershell` → `cmd`（按 `PATH` + `PATHEXT` 查找，最后回退 `cmd.exe`） |

- `findExecutable(name, env, isFile, platform)` 不启动子进程；默认用 `statSync` 判断文件。
- POSIX 分支始终使用 `path.posix` 语义，Windows 分支使用 `path.win32`，因此可以在任意宿主上测试另一平台的分支。
- 测试通过注入 `platform` / `env` / `isFile` 覆盖所有分支，不依赖本机安装了什么 shell。

### 参数构造

| Shell | argv 形式 |
| --- | --- |
| zsh / bash / sh | `['-lc', command]` |
| pwsh / powershell | `['-NoProfile', '-Command', command]` |
| cmd | `['/d', '/s', '/c', command]` |

### UTF-8

`buildShellInvocation` 默认 `utf8: true`，对 Windows shell 加前缀：

- `cmd`：`chcp 65001 >NUL & <command>`
- `pwsh` / `powershell`：设置 `[Console]::OutputEncoding` 与 `$OutputEncoding` 后执行命令
- POSIX：命令不变（编码由 locale 与 `utf8Env()` 保证）

需要原样命令时传 `{ utf8: false }`。单独获取前缀用 `utf8ShellCommand(shell, command)`。

### 工具中的推荐用法（M1-05）

```ts
const shell = detectShell();
const invocation = buildShellInvocation(shell, command);
const child = spawn(invocation.path, invocation.args, {
  cwd,
  env: utf8Env(),
  windowsHide: true,
  // Unix 需要新进程组，killTree 才能一次终止整棵树；
  // Windows 不用 detached，交给 taskkill /T。
  detached: currentPlatform() !== 'win32',
});
```

---

## 3. 进程树终止

```ts
const result = await killTree(child.pid, { signal: 'SIGTERM', timeoutMs: 5000 });
isProcessAlive(pid); // signal 0；EPERM 视为存活
```

| 平台 | 行为 | `method` |
| --- | --- | --- |
| POSIX | `kill(-pid)` 终止进程组；失败/非组长时回退 `kill(pid)` | `group` / `process` |
| Windows | `taskkill /PID <pid> /T /F`，不经过 shell | `tree` |

- 进程已不存在视为成功（避免调用方在清理阶段报错）。
- Windows 忽略 `signal`（`taskkill /F` 强制终止）；需要优雅退出的工具应自行发送信号并等待。
- POSIX 想终止整棵子树，子进程必须以 `detached: true` 启动以形成新进程组；否则只能终止单个 pid。
- `killTree` 返回结构化结果，不抛异常；调用方负责记录失败与清理残留。
- 宿主异常退出导致遗留子进程不在本函数保证范围内（见 architecture.md 的失败模型）。

---

## 4. 路径

### `resolveWithin(root, target)`

- 以 `root` 为基准 `resolve`，用 `path.relative` 判断是否逃逸。
- 拒绝 `..`、外部绝对路径、跨盘符路径；允许根本身、根内绝对路径、以 `..foo` 命名的普通目录。
- 逃逸抛 `PathEscapeError`（`code = 'path_escape'`）。
- **这是词法检查**。符号链接逃逸需要文件工具在访问前额外 `realpath` 校验（M1-04），不要把本函数当成完整沙箱。

### `toLongPath(input, options?)`

- 仅 Windows；非 Windows 原样返回。
- 长度达到阈值（默认 260）且是绝对路径时加 `\\?\` 前缀；UNC 转为 `\\?\UNC\`。
- 已带 `\\?\` / `\\.\` 前缀或相对路径原样返回。
- 前缀要求反斜杠，因此会先把 `/` 规范化为 `\`。

---

## 5. EOL 保留

```ts
detectEol(text);        // 第一个换行符决定：'\r\n' 或 '\n'，无换行默认 '\n'
normalizeToEol(text, eol);
preserveEol(original, next); // 编辑内容沿用原文件 EOL
```

- 支持 CRLF、LF 与孤立 CR 的统一。
- 写文件工具应读原文件 → 修改 → `preserveEol(original, modified)`，否则单行修改会产生整文件 diff。
- 新建文件使用 `\n`（或项目约定）；不要把 CRLF 写进仓库夹具。

---

## 6. UTF-8

```ts
decodeUtf8(bytes);       // 严格；保留 BOM；非法字节抛 EncodingError(code = 'invalid_utf8')
decodeUtf8Lossy(bytes);  // 非法字节替换为 U+FFFD
encodeUtf8(text);
utf8Env({ base: process.env });
```

`utf8Env`：

- 返回新对象，不修改 `base`。
- 设置 `PYTHONUTF8=1`、`PYTHONIOENCODING=utf-8`。
- POSIX 在完全没有 `LANG` / `LC_ALL` 时补 `LANG=en_US.UTF-8`。
- Windows 不设置 `LANG`；控制台编码通过 `buildShellInvocation` 的命令前缀处理。

解码默认保留 BOM（`ignoreBOM: true`），由文件工具决定是否剥离/恢复，避免写回时丢失 BOM。
工具处理子进程输出时优先严格解码；确实需要容错时显式使用 `decodeUtf8Lossy` 并告知模型存在替换字符。

---

## 7. 系统钥匙串（M4-01）

`keychain.ts` 提供 `keychainGet(name)` / `keychainSet(name, value)` / `keychainDelete(name)`，服务名固定 `once-harness`（`DEFAULT_KEYCHAIN_SERVICE`），条目名限制 `[A-Za-z0-9._-]{1,128}`。

| 平台 | 读取 | 写入 | 删除 |
| --- | --- | --- | --- |
| macOS | `security find-generic-password -s once-harness -a NAME -w`（退出码 44 = 不存在） | `security -i` 经 **stdin** 执行 `add-generic-password`，随后回读校验 | `security delete-generic-password` |
| Windows | `powershell -NoProfile -NonInteractive -Command -`，WinRT `PasswordVault.Retrieve` | 同一通道；密钥以 base64 嵌入脚本，`PasswordCredential` 写入，随后回读校验 | `PasswordVault.Remove`（退出码 3 = 不存在） |

安全约束：

- 密钥不进入进程 argv：macOS 写入走 `security -i` 的 stdin，Windows 写入把 base64 放进 stdin 脚本；读取只传条目名。
- `security -i` 失败时也可能返回 0，因此写入后必须回读比对，不一致即 `KeychainError('failed')`。
- 值限制为可打印 ASCII（`\x20-\x7e`，≤ 8192）：macOS `security` 对非 ASCII 数据以十六进制回显，无法与普通值区分；API key / token 均为 ASCII。
- 不支持平台（非 darwin/win32）返回 `KeychainError('unavailable')`；宿主的 `${keychain:NAME}` 会回退 env 并告警。
- 测试通过 `KeychainError` 是否抛出来断言；`CommandRunner` 可注入，单测不触碰真实钥匙串；另有一个真实往返测试在 macOS / Windows CI 执行。

---

## 8. 硬规则

1. 平台判断只在本包；其它包用 `currentPlatform()` / `isWindows()`。
2. 不硬编码 `bash`、`/bin/sh`、`cmd.exe`；一律 `detectShell()` + `buildShellInvocation()`。
3. 终止子进程用 `killTree`，不要裸 `process.kill`（无法清理孙进程）。
4. 编辑文件保留原 EOL。
5. 默认插件不用原生模块。
6. 本包只使用 `node:*`，不依赖内核或宿主。

---

## 9. 测试

`packages/platform/test`：

| 文件 | 覆盖 |
| --- | --- |
| `shell.test.ts` | SHELL 优先、zsh/bash/sh 回退、pwsh/powershell/cmd 回退、PATH/PATHEXT、UTF-8 前缀 |
| `kill.test.ts` | 无效 pid、已退出进程、真实父+孙进程树终止（fixture） |
| `path.test.ts` | 根内路径、词法逃逸、长路径/UNC/已前缀/相对路径 |
| `eol-encoding.test.ts` | EOL 检测/规范化/保留、严格与宽容解码、`utf8Env` |
| `keychain.test.ts` | macOS `security -i` 与 Windows PasswordVault 命令构造、密钥不进 argv、回读校验、非法输入、真实钥匙串往返（CI 双平台） |

跨宿主测试原则：

- 用 `platform` / `env` / `isFile` 注入模拟另一平台，不依赖本机 shell。
- 进程树测试在真实平台运行：Unix 用 `detached: true` 新进程组，Windows 用 `taskkill /T`。
- CI 的 macOS 与 Windows 矩阵都会执行这些测试；任何平台特定改动都必须双平台通过。

---

## 10. M1 后续集成清单

- M1-04 文件工具：`resolveWithin` + `realpath`；`detectEol` / `preserveEol`；大小上限；`toLongPath`。
- M1-05 Shell 工具：`detectShell` + `buildShellInvocation` + `utf8Env`；Unix detached、Windows taskkill；超时后 `killTree`；输出截断。
- M1-09 JSONL 存储：路径与单写者锁使用本包路径抽象；EOL 不适用于 JSONL（固定 `\n`）。
- 新增平台差异时，先改 architecture.md §8，再在本包实现，并补双平台测试。
