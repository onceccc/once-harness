/** M0 演示策略：只读放行，写入询问；支持 ask/allow/deny 三种模式与会话级授权。 */

import type { Decision, Plugin } from '@once/kernel';

export type PolicyMode = 'ask' | 'allow' | 'deny';

export interface DemoPolicyOptions {
  mode?: PolicyMode;
}

export function createDemoPolicyPlugin(options: DemoPolicyOptions = {}): Plugin {
  return {
    id: '@once/plugin-demo-policy',
    setup(ctx) {
      const mode = readMode(ctx.config['mode'], options.mode);
      const granted = new Set<string>();

      ctx.on('tool.before', ({ tool }): Decision => {
        if (tool.annotations?.destructive) {
          return { action: 'deny', reason: '演示策略拒绝破坏性工具' };
        }
        if (mode === 'allow') return { action: 'allow' };
        if (mode === 'deny') return { action: 'deny', reason: '策略模式为 deny' };
        if (tool.annotations?.readOnly === true || granted.has(tool.name)) {
          return { action: 'allow' };
        }
        return { action: 'ask', reason: `工具 ${tool.name} 会修改环境，需要审批` };
      });

      ctx.on('approval.resolved', ({ call, approval }) => {
        if (approval.allowed && approval.scope === 'session') granted.add(call.name);
      });
    },
  };
}

function readMode(value: unknown, fallback: PolicyMode | undefined): PolicyMode {
  if (value === 'ask' || value === 'allow' || value === 'deny') return value;
  return fallback ?? 'ask';
}
