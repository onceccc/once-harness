# @once/plugin-tools-fs

文件工具插件：为编码 Agent 提供受工作目录约束的读取、写入、编辑与搜索能力。

## 用途

注册 `read_file` / `write_file` / `edit_file` / `glob` / `grep` 五个工具，覆盖日常改代码所需的最小文件操作集合。所有路径都相对会话工作目录解析，越界访问会被拒绝；扫描类工具自动跳过 `.git`、`node_modules` 与 `.once`。

- `read_file`：读取 UTF-8 文本，支持按行 `offset` / `limit` 分段读取，默认最多 2000 行、上限 10000 行。
- `write_file`：写入完整文件内容；覆盖已有文件时保留原 EOL 与 BOM。
- `edit_file`：精确字符串替换，默认要求唯一匹配，`replace_all` 显式开启才会替换多处。
- `glob`：按 `*`、`**`、`?`、`[abc]` 模式查找文件。
- `grep`：JavaScript 正则搜索文件内容，可配合 `glob` 过滤，自动跳过二进制文件。

## 配置

写入用户配置 `~/.once/config.json` 的 `pluginsConfig`（项目级配置不允许新增插件）：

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

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `maxFileBytes` | `1000000` | 单个文件读/写上限（字节），超出返回结构化错误 |
| `maxSearchResults` | `200` | `glob` / `grep` 单次最多返回条数 |
| `maxGrepFileBytes` | `1000000` | `grep` 单文件扫描上限 |
| `maxScannedFiles` | `5000` | 遍历时最多扫描的目录项数，防止大仓库卡死 |

## 注册能力

| 类型 | 名称 | 读写 | 风险 | 说明 |
| --- | --- | --- | --- | --- |
| Tool | `read_file` | 只读 | low | 读取文本文件 |
| Tool | `write_file` | 写入 | medium | 创建或覆盖文件，提供 diff 预览 |
| Tool | `edit_file` | 写入 | medium | 字符串替换，提供 diff 预览 |
| Tool | `glob` | 只读 | low | 文件名匹配 |
| Tool | `grep` | 只读 | low | 内容正则搜索 |

## 权限与风险

- 拥有宿主进程的完整文件系统权限，但所有路径先经词法校验，再用 `realpath` 防止符号链接逃逸到工作目录之外。
- 只能访问会话 `cwd` 及其子目录；绝对路径或 `..` 越界会失败。
- 写入与编辑默认进入策略审批（`@once/plugin-policy-default` 的 `ask`），工具本身不决定是否放行。
- 不发起网络请求，不读取环境变量。
- 大文件、二进制文件与超长输出会被上限截断，避免把不可控内容塞进上下文。
