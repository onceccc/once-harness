/** 默认策略：只读放行、写入询问、高危拒绝；记住会话级授权。 */

import { definePlugin, type Decision, type Plugin, type ToolCall, type ToolSpec } from '@once/plugin-sdk';

export type PolicyMode = 'ask' | 'allow' | 'deny';

export interface PolicyOptions {
  mode?: PolicyMode;
}

interface DangerousRule {
  pattern: RegExp;
  reason: string;
}

const EMPTY_GRANTS: ReadonlySet<string> = new Set();

const DANGEROUS_RULES: readonly DangerousRule[] = [
  { pattern: /\bmkfs(?:\.[a-z0-9]+)?\b/i, reason: '格式化文件系统' },
  { pattern: /\b(?:shutdown|reboot|poweroff|halt)\b/i, reason: '关闭或重启系统' },
  { pattern: /\bformat\s+[a-z]:/i, reason: '格式化磁盘' },
  { pattern: /\bdel\s+\/[fsq]/i, reason: '强制/递归删除' },
  {
    pattern: /\bRemove-Item\b[\s\S]*-Recurse[\s\S]*-Force[\s\S]*(?:[A-Za-z]:\\|\$HOME|\/)/i,
    reason: '递归强制删除',
  },
  { pattern: /\bdd\b[^\n]*\bof=\/dev\/(?:sd|nvme|disk)/i, reason: '向块设备写入' },
  { pattern: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'fork bomb' },
];

export function createPolicyPlugin(options: PolicyOptions = {}): Plugin {
  return {
    id: '@once/plugin-policy-default',
    setup(ctx) {
      const mode = readMode(ctx.config['mode'], options.mode);
      const grants = new Map<string, Set<string>>();

      ctx.on('tool.before', ({ call, tool }, hookCtx) =>
        decide(mode, grants.get(hookCtx.sessionId) ?? EMPTY_GRANTS, call, tool),
      );
      ctx.on('approval.resolved', ({ call, approval }, hookCtx) => {
        if (!approval.allowed || approval.scope !== 'session') return;
        let granted = grants.get(hookCtx.sessionId);
        if (!granted) {
          granted = new Set<string>();
          grants.set(hookCtx.sessionId, granted);
        }
        granted.add(call.name);
      });
    },
  };
}

export const policyPlugin = definePlugin(createPolicyPlugin());

export default policyPlugin;

export function isDangerousCommand(command: string): string | undefined {
  const sample = command.slice(0, 4000);
  if (isDangerousRm(sample)) return '递归删除根目录或家目录';
  for (const rule of DANGEROUS_RULES) {
    if (rule.pattern.test(sample)) return rule.reason;
  }
  return undefined;
}

/**
 * 识别 "rm -rf /"、"rm -fr ~" 这类递归删除根目录或家目录的命令。
 * 用分词 + 线性扫描实现：原先的正则 `(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+)+` 在相邻字符类重叠时
 * 存在回溯放大，而命令文本来自模型输出，属于不可信输入。
 */
function isDangerousRm(command: string): boolean {
  const tokens = command.split(/\s+/);
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i] !== 'rm') continue;
    let recursive = false;
    let j = i + 1;
    for (; j < tokens.length; j += 1) {
      const token = tokens[j] ?? '';
      if (!/^-{1,2}[a-zA-Z-]+$/.test(token)) break;
      if (/[rf]/i.test(token)) recursive = true;
    }
    const target = tokens[j];
    if (recursive && (target === '/' || target === '~')) return true;
  }
  return false;
}

function decide(
  mode: PolicyMode,
  granted: ReadonlySet<string>,
  call: ToolCall,
  tool: ToolSpec,
): Decision {
  if (tool.annotations?.destructive === true) {
    return { action: 'deny', reason: `工具 ${tool.name} 标记为破坏性操作` };
  }
  const command = commandOf(call.input);
  if (command) {
    const danger = isDangerousCommand(command);
    if (danger) return { action: 'deny', reason: `高危命令被拒绝: ${danger}` };
  }
  if (tool.annotations?.readOnly === true) return { action: 'allow' };
  if (mode === 'allow') return { action: 'allow' };
  if (mode === 'deny') return { action: 'deny', reason: '策略模式为 deny' };
  if (granted.has(tool.name)) return { action: 'allow' };
  return { action: 'ask', reason: `工具 ${tool.name} 会修改环境，需要审批` };
}

function commandOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const command = (input as { command?: unknown }).command;
  return typeof command === 'string' ? command : undefined;
}

function readMode(value: unknown, fallback: PolicyMode | undefined): PolicyMode {
  if (value === 'ask' || value === 'allow' || value === 'deny') return value;
  return fallback ?? 'ask';
}
