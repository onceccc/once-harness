# 模块：tools-builtin

路径：`packages/tools-builtin/src`
定位：内置工具实现。工具是模型影响外部世界的唯一出口。

---

## 1. 工具一览

| 工具 | 风险 | 并发 | 关键输入 | 说明 |
|---|---|---|---|---|
| `read_file` | safe | parallel | `path`, `offset`, `limit` | 返回带行号内容，默认 200 行 |
| `write_file` | ask | exclusive | `path`, `content` | 覆盖写入，自动建父目录，保留原 EOL |
| `edit_file` | ask | exclusive | `path`, `old_string`, `new_string`, `replace_all` | 精确替换，要求唯一匹配 |
| `glob` | safe | parallel | `pattern`, `limit` | 简化 glob，返回相对路径 |
| `grep` | safe | parallel | `pattern`, `glob`, `max_results` | 正则搜索，返回 文件:行号:内容 |
| `bash` | ask | exclusive | `command`, `timeout_ms` | 跨平台执行，超时清理进程树 |

---

## 2. 为什么这样设定

### 2.1 `edit_file` 是主力的修改方式，`write_file` 是兜底

`edit_file` 只改差异部分，天然产生小 diff，便于用户审批与代码评审。
`write_file` 会整文件覆盖，一旦模型对文件内容有误解，会静默丢失未提及的内容。

系统提示词中应引导模型优先使用 `edit_file`。`write_file` 适用于新建文件或整文件重写。

### 2.2 `edit_file` 的换行归一

文件可能是 CRLF，而模型给出的 `old_string` 几乎总是 LF。
若不归一，匹配**永远失败**，模型会陷入「报错 -> 重试 -> 再报错」的循环。

实现：读入后 `toLf`，匹配与替换都在 LF 下进行，写回时 `applyEol` 还原。

### 2.3 `edit_file` 要求唯一匹配

`countOccurrences` 为 0 时返回失败，大于 1 且未开 `replace_all` 时也返回失败，并提示「提供更长上下文」。
这样可以避免模型「以为改了一处、实际改了全局」。

### 2.4 `bash` 必须是 exclusive

命令可能修改任意文件，无法静态判断其影响范围。
与任何其它工具并发都是不安全的（例如同时执行 `write_file`，结果不可预期）。

### 2.5 `bash` 的进程树清理

- `spawn` 时必须 `detached: true`，让子进程成为独立进程组。
- 超时或中断时调用 `killTree(child.pid)`。
- 少任何一步，`npm test` 之类的孙进程都会残留。

### 2.6 `grep` / `glob` 的遍历上限

`walkFiles` 默认忽略 `node_modules`、`.git`、`dist`、`build`、`.once-harness`，并限制最多 5000 个文件。
超限时结果标记 `truncated`，提示模型缩小范围。

不做上限的后果：在大型仓库根目录执行 `glob **/*` 会让进程卡住数十秒并占用大量内存。

---

## 3. 坑位清单

| 坑 | 触发条件 | 规避 |
|---|---|---|
| **Windows 下 stdout 为空、退出码恒 0** | `spawn` 传 `detached: true` | Windows 必须 `detached: false`；只有 POSIX 需要它构成进程组（CI windows-latest 实测，`echo` 无输出、`exit 3` 不报错） |
| 读到二进制文件乱码 | `read_file` 指向图片/可执行文件 | 当前无检测，返回乱码；后续应加二进制嗅探并拒绝 |
| `grep` 正则灾难性回溯 | 模型给出 `(a+)+$` 这类模式 | 当前无保护；后续应限制单行长度或加执行超时 |
| `glob` 的 `**` 语义偏差 | 使用 `a/**` 这类结尾模式 | 当前实现会转成 `a/.*`，与标准 glob（匹配 `a` 本身）略有差异 |
| 大文件写入内存翻倍 | `write_file` 传超大 `content` | 受模型输出上限约束，暂未处理 |
| Windows 上 `node` 命令找不到 | PATH 不含 node 目录 | `-lc` 登录模式通常能覆盖；若失败检查 `ShellDescriptor` |

---

## 4. 测试

位置：`packages/tools-builtin/test/tools.test.ts`，随 `npm test` 运行。每个用例在 `os.tmpdir()` 下建独立临时目录，用后删除。

| 用例 | 守护的行为 |
|---|---|
| `write_file` 保留 CRLF | 改写 Windows 文件时不会把整文件变成 LF |
| `write_file` 新建文件用 LF | 新文件不继承平台默认换行 |
| `edit_file` 在 CRLF 文件中匹配 LF 的 `old_string` | 换行归一后仍能命中，且写回保留 CRLF |
| `edit_file` 多处匹配拒绝 | 不会「以为改一处、实际改全部」 |
| `edit_file` 找不到目标 | 返回可读原因，模型可自我纠正 |
| `read_file` 行号与分段 | `offset` / `limit` 语义正确 |
| `glob` 忽略 `node_modules` | 不会在大仓库里卡死 |
| `grep` 输出格式 | `文件:行号:内容` 可被模型解析 |
| `bash` 成功 / 非零退出 | 退出码正确映射到 `isError` |

**一致性约定**：成功时 `ToolResult` 不写 `isError` 字段（即 `undefined`），失败时写 `true`。
不要用 `isError: false` 表示成功——两种「成功」语义会让调用方写出 `=== undefined` 这类脆弱判断。

---

## 5. 新增工具检查清单

1. `spec.description` 要写清「什么时候用它」而不是「它做什么」。模型靠描述决定是否调用。
2. `inputSchema` 用 `additionalProperties: false`，让模型少传无关字段。
3. 风险等级：只读 -> `safe`，写文件/执行命令 -> `ask`，不可逆破坏性操作 -> `dangerous`。
4. 并发语义：只读 -> `parallel`，其余 -> `exclusive`。
5. 实现 `summarize`，让审批界面能一句话说清要做什么。
6. 所有异常都要转成 `{ isError: true }` 的结果，而不是抛出——抛出会被执行器捕获，但错误信息缺少上下文。
7. 监听 `ctx.signal`，在中断时清理已启动的资源。
8. 在本文件补一行工具表格与对应说明。
