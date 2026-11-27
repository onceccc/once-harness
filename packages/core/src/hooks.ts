import type { StopReason } from './events';
import type { ToolCall, ToolResult, Usage } from './types';

export interface HookContext {
  readonly agentId: string;
  readonly turnId: string;
  readonly cwd: string;
}

/** 工具执行前的钩子决定。 */
export type ToolHookDecision =
  | { action: 'continue' }
  | { action: 'modify'; input: unknown }
  | { action: 'deny'; reason: string };

export interface TurnSummary {
  turnId: string;
  stopReason: StopReason;
  steps: number;
  usage: Usage;
}

/**
 * 生命周期钩子。
 *
 * 设计约束：
 * 1. **全部可选**，未实现即跳过，不要求扩展方实现空方法。
 * 2. **同步或异步均可**，调用方统一 `await`。
 * 3. **钩子抛错不得中断整轮**——扩展代码由第三方编写，其缺陷不应摧毁用户任务。
 *    实现方必须 try/catch 并降级为「无钩子」行为。
 *
 * 与 Policy 的区别：Policy 决定「是否允许」，Hooks 决定「如何变换」。
 * 两者都挂在工具边界上，但职责不同，不要混用。
 */
export interface Hooks {
  /** 用户提交后、进入模型前，可改写提示词（例如注入项目规范）。 */
  onUserPromptSubmit?(prompt: string, context: HookContext): Promise<string> | string;

  /** 工具执行前，可修改参数或直接拒绝。 */
  onToolBefore?(call: ToolCall, context: HookContext): Promise<ToolHookDecision> | ToolHookDecision;

  /** 工具执行后，可改写结果（例如脱敏、裁剪）。 */
  onToolAfter?(call: ToolCall, result: ToolResult, context: HookContext): Promise<ToolResult> | ToolResult;

  /** 一轮结束（含失败与中断）时触发，适合做通知、统计、清理。 */
  onTurnEnd?(summary: TurnSummary, context: HookContext): Promise<void> | void;
}

export const NO_HOOKS: Hooks = {};
