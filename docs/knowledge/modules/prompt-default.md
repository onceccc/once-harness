# 默认提示词插件（`@once/plugin-prompt-default`）

通过 `context.build` 注入基础系统段、工作目录与平台信息；不进入消息历史，不改变循环行为。

- 源码：`plugins/prompt-default/src`
- 公开入口：`@once/plugin-prompt-default`
- 体量预算：≤ 800 行（当前 33 行）
- 状态：**M1-07 已实现**；默认发行版已启用

---

## 1. 契约前提

M1-07 之前 `ContextDraft` 没有工作目录字段。本次先在 architecture.md 增加可选字段，再实现：

```ts
interface ContextDraft {
  system: PromptSection[];
  messages: Message[];
  tools: ToolSpec[];
  cwd?: string;   // 内核在 buildContextDraft 时填充
}
```

内核 `Session.buildContextDraft()` 始终填入 `cwd`；插件读取时才需要判空。

---

## 2. 注入内容

每次 `context.build` 都 `unshift` 三个系统段（顺序固定）：

| id | 内容 |
| --- | --- |
| `prompt.default` | 角色定位、只能通过工具影响环境、不要臆造工具、修改前确认文件、完成后总结 |
| `prompt.cwd` | `工作目录：<cwd>`；缺失时显示 `(未知)` |
| `prompt.platform` | `平台：macOS / Windows / other` |

- 系统段每次请求重新组装，不写入 durable 事件或消息历史。
- 其他插件可以在其后追加；后执行的 `context.build` 看到前面的修改。
- 配置 `instructions` 可追加到基础段末尾：

```json
{
  "pluginsConfig": {
    "@once/plugin-prompt-default": { "instructions": "只修改必要文件。" }
  }
}
```

---

## 3. 可移除性

- 移除插件后 `system` 为空，循环、工具、审批全部照常。
- 插件不注册工具、不订阅事件、不读写文件。
- 提示词策略可替换：第三方插件可以用不同措辞或动态检索实现同名/不同 id 的系统段。

---

## 4. 测试

`plugins/prompt-default/test/prompt.test.ts`（3 个）：

- 注入三段，id 与顺序正确；cwd/platform 正确；消息历史不含系统文案；
- 无提示词插件时循环正常、system 为空；
- `instructions` 配置生效。

---

## 5. 已知限制

- 静态产品文案，不含项目级规则文件（如 AGENTS.md）读取；后续可作为独立插件。
- 不做上下文压缩（M1-08）。
- 平台信息只提供名称，不提供 shell 路径/版本；Shell 工具自身负责执行细节。
