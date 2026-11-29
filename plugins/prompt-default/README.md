# @once/plugin-prompt-default

默认提示词插件：为每次模型请求注入基础系统段、工作目录与平台信息。

## 用途

订阅 `context.build` 钩子，在上下文草稿的系统段前部插入三条稳定文本：

- `prompt.default`：编码助手的基本行为约束（只能用提供的工具、修改前先确认文件、完成后用中文总结）。
- `prompt.cwd`：当前会话工作目录。
- `prompt.platform`：`macOS` / `Windows` / 平台标识。

这些文本只影响模型看到的上下文，不改写会话事件或用户消息。

## 配置

```json
{
  "pluginsConfig": {
    "@once/plugin-prompt-default": {
      "instructions": "本仓库使用 TypeScript strict，提交前必须跑 npm run verify。"
    }
  }
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `instructions` | 无 | 追加在基础系统段后的项目约定；空字符串视为未设置 |

## 注册能力

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| Hook | `context.build` | 向 `draft.system` 前部插入提示段 |

不注册工具、Provider、命令或存储。

## 权限与风险

- 不读写文件、不访问网络，只修改内存中的上下文草稿。
- 提示词会影响模型行为，但**不能替代权限控制**；工具是否执行仍由策略与审批决定。
- `instructions` 来自用户配置，若写入不可信文本，等于把它介绍给模型；项目级配置不能覆盖该字段。
- 移除本插件后循环仍可运行，只是缺少默认提示。
