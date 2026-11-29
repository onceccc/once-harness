# 文件工具插件（`@once/plugin-tools-fs`）

提供 `read_file` / `write_file` / `edit_file` / `glob` / `grep`，覆盖日常读取、修改与搜索。

- 源码：`plugins/tools-fs/src`
- 公开入口：`@once/plugin-tools-fs`
- 体量预算：≤ 800 行（当前 771 行）
- 状态：M1-04 已实现；M4-06 增加扫描/编码/长路径边界

---

## 1. 工具一览

| 工具 | 只读 | 风险 | 行为 |
| --- | :---: | --- | --- |
| `read_file` | ✅ | low | 读取 UTF-8 文本；`offset`/`limit` 按行读取 |
| `write_file` | ❌ | medium | 覆盖/创建；保留已有 EOL 与 BOM；带 diff preview |
| `edit_file` | ❌ | medium | 精确字符串替换；默认唯一匹配，`replace_all` 显式开启 |
| `glob` | ✅ | low | `*` / `**` / `?` / `[abc]`；跳过 `.git` / `node_modules` / `.once` |
| `grep` | ✅ | low | 逐行正则搜索；可按 glob 过滤；跳过二进制与超大文件 |

写工具都提供 `preview()`，审批界面可展示统一 diff；`readOnly` 标注让策略插件只读放行。

---

## 2. 配置

```json
{
  "pluginsConfig": {
    "@once/plugin-tools-fs": {
      "maxFileBytes": 1000000,
      "maxSearchResults": 200,
      "maxGrepFileBytes": 1000000,
      "maxScannedFiles": 5000
    }
  }
}
```

| 键 | 默认 | 作用 |
| --- | ---: | --- |
| `maxFileBytes` | 1,000,000 | read/write/edit 的单文件上限 |
| `maxSearchResults` | 200 | glob/grep 默认结果上限 |
| `maxGrepFileBytes` | 1,000,000 | grep 单文件上限 |
| `maxScannedFiles` | 5,000 | glob / grep 遍历的目录项上限（文件 + 目录） |

非法值回退默认；调用参数只能收紧结果上限，不能超过配置。

---

## 3. 路径安全

所有路径先用 `resolveWithin(cwd, input)` 做词法检查，再用 `realpath` 做符号链接检查：

- **读**：`realpath(cwd)` 与 `realpath(target)` 都必须是真实路径，且真实目标在真实工作目录内。
- **写**：目标已存在 → 校验真实目标；不存在 → 向上找到最近已存在的祖先目录，校验其真实路径在工作目录内，再创建目录。
- 目录遍历（glob/grep）**不跟随符号链接**。
- 逃逸统一抛 `PathEscapeError`，工具转成 `[read_failed]` / `[write_failed]` 等结构化错误。

这是应用层防护，不替代操作系统权限；插件仍是进程内可信代码（见 architecture §5.5）。

---

- Windows 长路径：所有 fs 调用经 `fsPath()` → `toLongPath()` 加 `\\?\` 前缀（非 Windows 原样返回）；用户输入与错误信息仍显示原路径。
- `read_file` 遇到 UTF-16 BOM（LE/BE）直接报「UTF-16 文件不支持」，不再误判为二进制。

## 4. 读、写、编辑语义

### read_file

- 严格 UTF-8；二进制（前 8KB 含 NUL）拒绝；超过 `maxFileBytes` 拒绝。
- 无参数时返回完整内容；文件超过 2000 行或指定 `offset`/`limit` 时按行截取，并附 `[... 文件共 N 行，已显示 a-b 行]`。
- BOM 被剥离后再返回给模型；`data` 带 `bytes`、`totalLines`、`start`、`end`。

### write_file

- 覆盖已有文件时：检测原 EOL（首个换行）并把新内容规范化为同一 EOL；保留 BOM。
- 新文件按传入内容原样写入。
- 写入前检查字节数上限；`mkdir -p` 父目录。
- `preview` 生成朴素统一 diff（公共前缀/后缀 + 变更块，超过 120 行截断），仅用于审批展示。

### edit_file

- 匹配前把文件和 `old_string` / `new_string` 统一为 `\n`，写回时恢复原 EOL → 模型无需关心 CRLF。
- 空 `old_string` 拒绝；0 匹配报错；多于 1 处且未设 `replace_all` 报错，要求更多上下文。
- BOM 在匹配前剥离、写回时恢复。
- 返回替换次数与 `data.replaced`。

---

## 5. glob 与 grep

### glob

- 模式必须相对；拒绝绝对路径与 `..`。
- 无 `/` 的模式（如 `*.ts`）自动视为 `**/*.ts`（任意深度文件名）。
- 支持 `**/`（零或多级目录）、`*`、`?`、字符类。
- 自动跳过 `.git`、`node_modules`、`.once`；不跟随符号链接。
- 返回相对工作目录的 POSIX 风格路径，按字典序排序。
- 遍历受 `maxScannedFiles` 限制；达到上限时提前结束并输出 `[... 扫描已达上限 N 个条目]`。

### grep

- 输入是 JavaScript 正则；非法正则返回 `[grep_failed] 非法正则`。
- 默认大小写敏感，可设 `case_sensitive: false`。
- 只搜索不超过 `maxGrepFileBytes` 的文件；二进制跳过；用宽容 UTF-8 解码。
- 输出 `path:line: text`；最多 `max_results` 条；超过 `maxScannedFiles` 或结果上限时标注截断。
- 正则长度上限 500 字符；单条匹配行展示上限 400 字符（超出加 `…`），避免一次性把超长行灌进上下文。
- 遍历同样受 `maxScannedFiles` 限制，目录特别多时不会无限扫描。

---

## 6. 测试

`plugins/tools-fs/test/tools-fs.test.ts`（10 个）：

- read：UTF-8、offset/limit、二进制、大小上限、词法逃逸；
- read：符号链接逃逸（Windows 跳过创建符号链接）；
- write：嵌套创建、CRLF/BOM 保留、diff preview、逃逸；
- edit：唯一匹配、`replace_all`、CRLF 保留、未找到、空 needle；
- glob：`**`、任意深度、依赖目录跳过、结果上限、逃逸；
- grep：匹配行、glob 过滤、大小写、二进制、非法正则、超长正则拒绝、超长行截断；
- glob 扫描上限；UTF-16 文件报错；
- 注解与插件 setup 注册 5 个工具。

M4-06 新增：UTF-16 BOM 明确报错、glob 扫描上限、grep 正则/行长度上限。

测试使用 `mkdtemp` 临时目录；符号链接用例在 Windows 上跳过（创建符号链接需要额外权限），路径逃逸的 Windows 行为由词法/真实路径测试覆盖。

---

## 7. 已知限制

- 读文件暂不显示行号；模型依靠 grep/offset 定位。
- Windows 符号链接测试跳过；程序逻辑仍执行 `realpath` 校验。
- glob 不支持忽略文件（`.gitignore`）与花括号展开。
- grep 是逐行正则，不支持多行正则；二进制文件整体跳过。
- 写文件不是原子替换，崩溃窗口由 at-least-once 语义承担；后续可评估原子写。
- 不保留文件权限位；后续评估。
- grep 的正则仍由 JS 引擎同步执行，没有超时：已限制正则长度（500）与单行长度（400），但复杂回溯仍可能变慢；不要对不可信正则寄予沙箱级隔离。
- 所有限制不影响 M1 验收：读取、修改、跑测试闭环。
