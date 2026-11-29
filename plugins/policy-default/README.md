# @once/plugin-policy-default

默认工具策略插件：只读放行、写入询问、高危拒绝，并记住会话级授权。

## 用途

订阅内核的 `tool.before` 钩子，为每次工具调用给出 `allow` / `ask` / `deny` 决策。没有策略插件时内核默认 `ask`；本插件提供开箱可用的规则：

- 工具标注 `destructive: true` → 直接拒绝。
- 命令文本命中高危规则（`mkfs`、`shutdown`/`reboot`、`format X:`、强制递归删除、向块设备 `dd`、fork bomb 等）→ 直接拒绝。
- 工具标注 `readOnly: true` → 放行。
- 其余工具按模式处理：`allow` 放行、`deny` 拒绝、`ask` 进入审批。
- 审批选择「本会话允许」后，同一会话内同名工具不再询问。

## 配置

```json
{
  "pluginsConfig": {
    "@once/plugin-policy-default": { "mode": "ask" }
  }
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `mode` | `"ask"` | `ask` 交互审批；`allow` 非高危写操作直接放行；`deny` 除只读外全部拒绝 |

命令行 `--yes` 会把模式切到 `allow`，但高危规则与 `destructive` 标注仍会拒绝。

## 注册能力

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| Hook | `tool.before` | 返回工具调用决策，fail-closed |
| Hook | `approval.resolved` | 记录 `scope: "session"` 的授权 |

不注册工具、Provider 或命令。

## 权限与风险

- 只做决策，不执行工具；真正的执行与超时仍由内核调度。
- 高危命令识别是**启发式规则**，不能替代沙箱；未知形态的危险命令仍可能进入审批。
- `mode: "allow"` 会跳过大部分写入审批，只适合完全信任的代理场景。
- 会话级授权只保存在插件内存中，宿主重启后失效。
- 不读写文件、不访问网络。
