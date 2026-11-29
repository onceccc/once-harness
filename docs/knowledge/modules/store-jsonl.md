# JSONL 存储插件（`@once/plugin-store-jsonl`）

会话事件持久化与恢复的默认实现：append-only JSONL、单写者锁、stale lock 接管、崩溃残留容错。

- 源码：`plugins/store-jsonl/src`
- 公开入口：`@once/plugin-store-jsonl`
- 体量预算：≤ 800 行（当前 293 行）
- 状态：**M1-09 实现、M1-10 已接入宿主**（store 选择、durable 落盘、resume）；CLI `session list/resume` 在 M1-11

---

## 1. 磁盘布局

以 `root` 为数据目录：

```text
<root>/
├─ sessions/
│  └─ <sessionId>/
│     └─ events.jsonl      # 每行一个 HarnessEvent
└─ run/
   ├─ store.lock           # 单写者锁（JSON）
   └─ store.lock.takeover  # stale 接管互斥边车（短暂存在）
```

`root` 来源：

1. 插件配置 `ctx.config.root`（字符串且非空）；
2. 否则使用宿主提供的 `ctx.dataDir`。

宿主在 M1-10 起会自动把选中 store 插件的 `config.root` 指向宿主 `dataDir`（默认 `~/.once`），从而得到架构约定的 `~/.once/sessions`；直接构造插件时默认落在插件自己的 `ctx.dataDir` 下。

```json
{
  "pluginsConfig": {
    "@once/plugin-store-jsonl": { "root": "/home/user/.once" }
  }
}
```

---

## 2. `SessionStore` 契约实现

```ts
interface SessionStore {
  init(): Promise<void>;
  append(sessionId: string, events: ReadonlyArray<HarnessEvent>): Promise<void>;
  load(sessionId: string): Promise<HarnessEvent[]>;
  list(): Promise<SessionSummary[]>;
}
```

| 方法 | 行为 |
| --- | --- |
| `init()` | 创建目录、获取单写者锁；已被活跃写者占用时抛 `StoreLockedError` |
| `append()` | 序列化全部事件为一行一个 JSON，原子追加；未初始化/正在关闭/非法 sessionId 直接拒绝 |
| `load()` | 读取并解析；最后一行崩溃残留被忽略并告警；会话不存在抛 `SessionNotFoundError` |
| `list()` | 扫描 `sessions/*/events.jsonl`，以 `session.created` 推导 cwd，model 取最后一次 `session.model.changed`，按最后事件时间倒序 |

类额外提供 `close()`：等待在途写入，按 token 匹配释放锁。插件通过 `ctx.onDispose(() => store.close())` 调用；宿主关闭（撤销插件）时自动执行。

错误类型：

- `StoreLockedError`（`code = 'store_locked'`）
- `SessionNotFoundError`（`code = 'session_not_found'`）

---

## 3. 单写者锁

锁文件内容：

```json
{ "pid": 12345, "token": "uuid", "startedAt": 1700000000000 }
```

规则：

1. **原子创建**：先写临时文件，再 `link()` 到 `store.lock`。硬链接在目标存在时原子失败（`EEXIST`），且其他进程读到的锁内容一定完整，不会把“刚创建尚未写入的空锁”误判为 stale。
2. **活跃写者拒绝**：锁中 pid 仍存活 → `StoreLockedError`；同一进程内第二个写者也拒绝。
3. **stale 接管**：pid 不存活时，先通过 `store.lock.takeover` 边车硬链接获得接管权，**再次确认**原锁已 stale，再删除并重试创建。边车避免两个进程同时删除对方刚创建的新锁。
4. **安全释放**：`close()` 只在锁内 token 与自身一致时删除；若已被接管，只告警不删除。
5. **PID 复用**：记录 `startedAt` 仅用于诊断；当前版本用 pid 存活判断 stale，不做跨进程启动时间核对。崩溃后 pid 被复用且恰好存活时，可能需要人工清理锁（v1 可接受限制）。

锁路径：`<root>/run/store.lock`，权限 0600（Windows 使用当前用户 ACL）。

---

## 4. 写入、崩溃与恢复

- 同一个 store 实例内的 `append` 通过 promise 队列串行化；一次调用批量写入多行（单个 `appendFile`），避免行交错。
- 跨进程由锁保证：数据目录同时只有一个写者。
- 不承诺掉电零丢失：不做每次 fsync。崩溃通常最多丢失最后一段未落盘内容或留下半行。
- `load` 对无法解析的行记录告警并跳过；末尾半行因此不会阻断恢复。
- **at-least-once**：工具已产生副作用但 `tool.completed` 未落盘时，恢复后该调用被视为未执行。写工具应尽量幂等（M1-04 / M1-05）。
- 恢复流程：`store.load(sessionId)` → `harness.replaySession(events, fallback)` → 内核折叠消息并修复半截 turn。store 本身不改写日志、不重放插件状态。

---

## 5. 会话 id 与安全

- sessionId 必须匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$`；拒绝 `.`、`..`、分隔符与空值，防止路径逃逸。
- 事件内容原样序列化；宿主机密不得进入事件（工具参数/结果会落盘，插件需自行脱敏）。

---

## 6. 测试

`plugins/store-jsonl/test/store.test.ts`（9 个）：

- append/load/list 往返与 summary 字段；
- 缺失会话错误；
- 半行崩溃残留被忽略；
- 双写者拒绝、关闭后释放；
- stale lock 接管；
- `close` 不删除接管者锁；
- 20 路并发 append 行不交错；
- 非法 sessionId；
- 插件装载/卸载 flush 与释放；
- store.load → `harness.replaySession` 恢复历史。

所有临时目录使用 `mkdtemp`，测试结束删除；双平台 CI 运行。

---

## 7. 宿主接入（M1-10）

- 宿主按 `config.store` 选择插件注册的 store；无配置且只有一个候选时自动选择。
- 选中后自动注入 `config.root = dataDir`（用户显式配置时优先）。
- `init()` 失败（已有写者）→ 宿主启动失败并清理已装载插件；不会静默双写。
- durable 事件经 `EventPersister` 缓冲后按会话批量 `append`；写失败只记日志。
- `host.flush()` / `host.close()` 保证写入完成后再卸载 store 插件、释放锁。
- `host.resumeSession(id)` = `store.load` → 内核重放 + 半截 turn 修复；`host.listSessions()` 读 store 摘要。

剩余：

- **M1-11**：CLI `session list` / `session resume`；无 store 时明确提示不可恢复。
- **M1-12**：杀进程恢复、半截 turn、双平台验收。
- 当前限制：无压缩/归档/保留策略；无跨主机共享。
