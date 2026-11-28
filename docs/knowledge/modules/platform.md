# 平台模块（`@once/platform`）

所有 macOS / Windows 差异必须收敛在这里。其它包（包括插件）禁止读取 `process.platform` 或硬编码 `bash`、`/bin/sh`、`cmd.exe`。

- 源码：`packages/platform/src`
- 预算：≤ 500 行，只使用 `node:*`
- 当前状态：**M0 包骨架**；M1-01 实现完整能力

---

## 1. 已有能力（M0）

```ts
export type SupportedPlatform = 'darwin' | 'win32';

currentPlatform(): SupportedPlatform | 'other'; // 唯一允许读取 process.platform 的位置
isWindows(): boolean;
PLATFORM_PACKAGE: string;
```

M0 的业务代码（内核、宿主、CLI）均未依赖平台分支；演示工具不触碰文件系统。

门禁：`scripts/check-kernel.mjs` 扫描 `packages/*`、`apps/*`、`plugins/*` 的 `src`，除 `packages/platform` 外出现 `process.platform` 即失败。

---

## 2. M1-01 目标能力

| 关注点 | macOS | Windows | 计划 API |
| --- | --- | --- | --- |
| Shell | `zsh -lc` | `pwsh -NoProfile -Command`，回退 `powershell` / `cmd` | `detectShell()` |
| 进程树终止 | 进程组 `kill(-pid)` | `taskkill /PID <pid> /T /F` | `killTree(pid)` |
| 路径 | POSIX | 盘符、反斜杠、大小写不敏感 | 基于 `node:path`，禁止字符串拼接 |
| 长路径 | 无限制 | 默认 260 字符 | 超长时加 `\\?\` 前缀 |
| 换行 | LF | CRLF | 编辑保留原文件 EOL |
| 编码 | UTF-8 | 控制台可能 GBK/CP936 | 子进程强制 UTF-8，必要时 `chcp 65001` |

接口设计时注意：

- `detectShell` 返回可执行路径与参数构造器，不要让调用方拼 shell 字符串。
- `killTree` 必须处理“进程已退出”“不是进程组根”“Windows 权限不足”等失败路径，返回结构化结果。
- EOL 工具应提供“检测原文件 EOL + 按原 EOL 写回”的能力，避免单行修改产生整文件 diff。
- 编码工具对 stdout 做严格 UTF-8 解码，无法解码时报告而不是静默替换。

---

## 3. 硬规则

1. 平台判断只在本包。
2. 终止子进程必须用 `killTree`，普通 `kill` 无法清理孙进程。
3. 编辑文件保留原 EOL。
4. 默认插件不用原生模块；需要 pty 等能力时作为可选插件并自行承担双平台构建。
5. 本包只能使用 `node:*`，不依赖内核或宿主。

---

## 4. 测试要求

M1-01 的单测必须在 macOS 与 Windows 各跑一次（CI 矩阵）：

- `detectShell`：实际跑一个短命令，断言 stdout 与退出码。
- UTF-8：输出含中文的脚本，断言解码正确。
- `killTree`：启动一个派生子进程的长任务，终止父进程后断言子进程也消失（Windows 用 `tasklist` 或进程查询验证）。
- EOL：准备 LF / CRLF 夹具，修改一行后断言其余行 EOL 不变。

CI 使用 `npm run verify`；平台测试不要依赖交互式 shell、管理员权限或网络。

---

## 5. 为什么先做

`detectShell`、`killTree`、EOL 是后续文件/Shell 工具的高频事故源。留到 M1-04 / M1-05 再补，会变成散落在工具里的补丁，并让 Windows 问题在后期才暴露。M1-01 应作为进入 M1 的第一个任务。
