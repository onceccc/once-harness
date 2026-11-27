import type { Decision, Policy, PolicyMeta, RiskLevel, ToolCall } from '@once-harness/core';

export interface DefaultPolicyOptions {
  /** 只读工作目录内是否自动放行 safe 工具，默认 true。 */
  autoAllowSafe?: boolean;
  /** 需要无条件拒绝的工具名列表。 */
  denyList?: readonly string[];
}

/**
 * 默认权限策略。
 *
 * 判定规则（自上而下，先命中先返回）：
 * 1. 命中拒绝列表 → deny
 * 2. 风险为 safe 且开启自动放行 → allow
 * 3. 其余一律 ask
 *
 * 刻意不提供「dangerous 直接放行」的配置开关：危险操作必须经过显式审批，
 * 这是安全默认值，需要更宽松行为时应换用自定义 Policy，而非改开关。
 */
export class DefaultPolicy implements Policy {
  private readonly options: Required<DefaultPolicyOptions>;

  constructor(options: DefaultPolicyOptions = {}) {
    this.options = {
      autoAllowSafe: options.autoAllowSafe ?? true,
      denyList: options.denyList ?? [],
    };
  }

  decide(call: ToolCall, meta: PolicyMeta): Decision {
    if (this.options.denyList.includes(call.name)) {
      return { kind: 'deny', reason: `工具 ${call.name} 在拒绝列表中` };
    }
    if (meta.risk === 'safe' && this.options.autoAllowSafe) {
      return { kind: 'allow' };
    }
    return {
      kind: 'ask',
      request: {
        callId: call.id,
        toolName: call.name,
        risk: meta.risk,
        summary: meta.summary,
        input: call.input,
      },
    };
  }
}

export function riskOf(risk: RiskLevel | undefined): RiskLevel {
  return risk ?? 'ask';
}
