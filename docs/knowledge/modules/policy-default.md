# 默认策略插件（`@once/plugin-policy-default`）

通过 `tool.before` 决定 allow / ask / deny；通过 `approval.resolved` 记住会话级授权。不注册工具，不弹窗。

- 源码：`plugins/policy-default/src`
- 公开入口：`@once/plugin-policy-default`
- 体量预算：≤ 800 行（当前 71 行）
- 状态：**M1-06 已实现**；默认发行版集成在 M1-12

---

## 1. 配置

```json
{
  "pluginsConfig": {
    "@once/plugin-policy-default": { "mode": "ask" }
  }
}
```

| `mode` | 行为 |
| --- | --- |
| `ask`（默认） | 只读 allow；其他 ask；高危 deny |
| `allow` | 只读/普通操作 allow；高危仍 deny |
| `deny` | 只读 allow；其他 deny；高危 deny |

CLI `--yes` 会把 `mode` 切到 `allow`；**内核没有旁路**，仍记录 `tool.decided`，高危规则也不会被 allow 绕过。

---

## 2. 判定顺序

1. `tool.annotations.destructive === true` → **deny**（任何 mode）。
2. 若调用参数含 `command` 字符串且命中高危规则 → **deny**（任何 mode）。
3. `readOnly === true` → **allow**。
4. `mode === 'allow'` → allow。
5. `mode === 'deny'` → deny。
6. 当前 session 已对该工具授权 → allow。
7. 其余 → ask，原因包含工具名。

多个策略插件并存时，内核聚合固定为 `deny > ask > allow`；本插件无法放宽其它插件的拒绝。

---

## 3. 高危命令

对参数 `command` 做保守正则匹配（最多 4000 字符），命中即拒绝：

- `rm -rf /`、`rm -fr ~` 等递归删除根/家目录；
- `mkfs*`、`format X:`、向块设备 `dd`；
- `shutdown` / `reboot` / `poweroff` / `halt`；
- Windows `del /f|/s|/q`、`Remove-Item -Recurse -Force`；
- fork bomb。

这是启发式防线，不替代沙箱；误报/漏报都可接受，策略插件可替换（第二实现测试）。

---

## 4. 会话级授权

- `approval.resolved` 且 `allowed && scope === 'session'` 时，把工具名加入 **该 session 的授权集合**。
- 授权按 sessionId 隔离：`s1` 的授权不会影响 `s2`。
- `scope: 'once'` 不记住。
- 授权只存在插件内存；宿主重启/插件 reload 后丢失（M2 可评估持久化）。
- 本插件不保存审批记录；审计由 durable 事件 `tool.decided` / UI 负责。

---

## 5. 测试

`plugins/policy-default/test/policy.test.ts`（6 个）：

- 只读放行、写入 ask、destructive deny；
- 高危命令在 ask/allow/deny 三种模式都 deny，普通命令按模式判定；
- 会话授权仅同 session 生效，且拒绝的审批不授权；
- allow/deny 模式与只读优先级；
- 高危规则表与普通命令不误伤；
- 加载后不注册工具。

---

## 6. 已知限制

- 高危规则是正则启发式，覆盖常见破坏性命令，不是完整命令解析器。
- 依赖工具正确标注 `destructive` / `readOnly` / `risk`；虚报只读会绕过 ask。
- 项目级 `pluginsConfig` 在 M1 被宿主忽略，因此 clone 仓库不能把 mode 改成 allow（M2-06 会提供更细的收紧 schema）。
- 授权按工具名而非具体参数；对同一工具的任意参数生效，这是 `scope: 'session'` 的既定语义。
- 无持久化、无按项目/目录的策略分层（M2 评估）。
