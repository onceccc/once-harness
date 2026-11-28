/** 终端审批桥：只展示与询问，策略判定仍在插件。 */

import type { ApprovalHandler, ApprovalRequest } from '@once/host';

export interface Prompter {
  question(prompt: string): Promise<string>;
  close(): void;
}

export interface TerminalApproverOptions {
  prompter: Prompter;
  stdout?: NodeJS.WritableStream;
  interactive?: boolean;
}

export function createTerminalApprover(options: TerminalApproverOptions): ApprovalHandler {
  const out = options.stdout ?? process.stdout;
  const interactive = options.interactive ?? process.stdin.isTTY === true;

  return async (request) => {
    if (!interactive) {
      return { allowed: false, reason: '非交互模式且未开启 --yes' };
    }
    printRequest(out, request);
    let answer: string;
    try {
      answer = await options.prompter.question('允许执行？[y] 本次 / [s] 本会话 / [N] 拒绝: ');
    } catch {
      return { allowed: false, reason: '审批输入已关闭' };
    }
    const normalized = answer.trim().toLowerCase();
    if (normalized === 'y' || normalized === 'yes') return { allowed: true, scope: 'once' };
    if (normalized === 's' || normalized === 'session') return { allowed: true, scope: 'session' };
    return { allowed: false, reason: '用户拒绝' };
  };
}

function printRequest(out: NodeJS.WritableStream, request: ApprovalRequest): void {
  out.write('\n');
  out.write(`⚠ 审批请求: ${request.preview?.title ?? request.tool.name}\n`);
  if (request.preview?.detail) out.write(`  ${request.preview.detail}\n`);
  if (request.preview?.diff) {
    for (const line of request.preview.diff.split('\n')) out.write(`  ${line}\n`);
  } else {
    out.write(`  参数: ${oneLine(JSON.stringify(request.input), 500)}\n`);
  }
  if (request.risk) out.write(`  风险: ${request.risk}\n`);
}

function oneLine(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
