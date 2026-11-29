# @once/plugin-store-jsonl

JSONL 会话存储插件：每个会话一个 append-only 事件文件，支持恢复、列表与单写者锁。

## 用途

把宿主产生的事件按顺序追加到磁盘，作为会话的 durable 日志：

```text
<root>/sessions/<sessionId>/events.jsonl
<root>/run/store.lock
```

- `append`：按宿主调用顺序串行写入，每行一个事件。
- `load`：重放会话事件；容忍最后一行因崩溃只写入一半的情况（丢弃半行）。
- `list`：扫描会话目录，按 `updatedAt` 倒序返回摘要。
- 单写者锁：同一 `root` 同时只允许一个宿主写入；进程异常退出后，新宿主可通过锁信息接管 stale 锁。

## 配置

```json
{
  "pluginsConfig": {
    "@once/plugin-store-jsonl": { "root": "/Users/me/.once" }
  }
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `root` | 宿主数据目录（`~/.once`） | 存储根目录；被选为 `store` 时宿主自动注入 |

不配置 `root` 时会写到 `<root>/sessions`；`root` 建议使用绝对路径。

## 注册能力

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| Store | `@once/plugin-store-jsonl` | 会话事件持久化与重放 |

不注册工具、Provider 或命令。

## 权限与风险

- 会话内容会**明文**写入磁盘，可能包含代码、工具输出与用户输入；不加密、不上传。
- 锁只能防止同一数据目录并发写入，不能防止其它进程直接读写文件。
- stale 锁接管依据锁文件中的 pid/token；在网络文件系统上语义不保证。
- 删除 `root` 目录会永久丢失全部会话历史；插件本身不做轮转或清理。
- 写入失败会让 append 抛错，由宿主决定是否中断当前 turn。
