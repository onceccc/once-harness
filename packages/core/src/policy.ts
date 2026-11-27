import type { RiskLevel, ToolCall } from './types';

export interface ApprovalRequest {
  callId: string;
  toolName: string;
  risk: RiskLevel;
  summary: string;
  input: unknown;
}

export type Decision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; request: ApprovalRequest };

/**
 * 权限策略：系统内唯一的权限收口点。
 *
 * 只负责「判定」，不负责「如何问用户」。返回 `ask` 后由 Approver 决定交互方式，
 * 这样 CLI 与 IDE 可以共用同一套策略，只是审批界面不同。
 */
export interface Policy {
  decide(call: ToolCall, meta: PolicyMeta): Promise<Decision> | Decision;
}

export interface PolicyMeta {
  risk: RiskLevel;
  summary: string;
}

/** 审批交互抽象。返回 true 表示允许执行。 */
export interface Approver {
  request(request: ApprovalRequest): Promise<boolean>;
}
