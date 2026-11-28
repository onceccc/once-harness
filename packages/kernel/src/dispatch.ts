/** 工具调度：校验、权限聚合、审批、只读并行/写串行、超时、截断、结构化错误。 */

import type { EmitEvent } from './events.js';
import type { ApprovalResponse, HookContext } from './hooks.js';
import type { HookBus } from './hooks.js';
import type { PluginOperations } from './operations.js';
import type { Registry } from './registry.js';
import { validateValue, type JsonSchema } from './schema.js';
import type { Tool, ToolCall, ToolContext, ToolPreview, ToolResult, ToolSpec } from './tool.js';
import { errorMessage, isAbortError, type Limits, type Logger } from './utils.js';

export interface ApprovalRequest {
  sessionId: string;
  turnId: string;
  callId: string;
  tool: ToolSpec;
  input: unknown;
  preview?: ToolPreview;
  risk?: 'low' | 'medium' | 'high';
}

export type ApprovalHandler = (
  request: ApprovalRequest,
  signal: AbortSignal,
) => Promise<ApprovalResponse>;

export interface DispatchContext {
  sessionId: string;
  turnId: string;
  cwd: string;
  signal: AbortSignal;
  whitelist: readonly ToolSpec[];
  log: Logger;
}

export interface DispatchDeps {
  registry: Registry;
  hooks: HookBus;
  emit: EmitEvent;
  limits: Limits;
  approve: ApprovalHandler;
  /** 省略时不做在途操作跟踪（直接调用 dispatchCalls 的测试场景）。 */
  operations?: PluginOperations;
}

export interface ToolOutcome {
  call: ToolCall;
  result: ToolResult;
  executed: boolean;
}

interface ExecutablePlan {
  kind: 'tool';
  tool: Tool;
  owner: string;
  spec: ToolSpec;
  call: ToolCall;
  readOnly: boolean;
}

interface ResultPlan {
  kind: 'result';
  call: ToolCall;
  result: ToolResult;
}

type Plan = ExecutablePlan | ResultPlan;

export async function dispatchCalls(
  deps: DispatchDeps,
  calls: readonly ToolCall[],
  ctx: DispatchContext,
): Promise<ToolOutcome[]> {
  if (calls.length === 0) return [];
  const results: Array<ToolResult | undefined> = new Array(calls.length);
  const executed: boolean[] = new Array(calls.length).fill(false);
  const plans: Plan[] = [];

  for (const call of calls) {
    const plan = await planCall(deps, call, ctx);
    plans.push(plan);
    if (plan.kind === 'result') {
      results[plans.length - 1] = plan.result;
    }
  }

  let index = 0;
  while (index < plans.length) {
    const plan = plans[index];
    if (!plan) {
      index++;
      continue;
    }
    if (plan.kind === 'result') {
      index++;
      continue;
    }
    if (plan.readOnly) {
      const batch: Array<{ index: number; plan: ExecutablePlan }> = [];
      while (index < plans.length && batch.length < deps.limits.maxParallelTools) {
        const next = plans[index];
        if (!next || next.kind !== 'tool' || !next.readOnly) break;
        batch.push({ index, plan: next });
        index++;
      }
      const batchResults = await Promise.all(batch.map((item) => executeTool(deps, item.plan, ctx)));
      batch.forEach((item, offset) => {
        const result = batchResults[offset];
        if (result) {
          results[item.index] = result;
          executed[item.index] = true;
        }
      });
      continue;
    }
    results[index] = await executeTool(deps, plan, ctx);
    executed[index] = true;
    index++;
  }

  const outcomes: ToolOutcome[] = [];
  for (let position = 0; position < plans.length; position++) {
    const plan = plans[position];
    if (!plan) continue;
    const result = results[position] ?? failure('tool_error', '工具结果缺失');
    outcomes.push({ call: plan.call, result, executed: executed[position] === true });

    if (executed[position] && plan.kind === 'tool') {
      await deps.hooks.run(
        'tool.after',
        { call: plan.call, tool: plan.spec, result },
        hookContext(ctx),
      );
    }
  }
  return outcomes;
}

async function planCall(deps: DispatchDeps, call: ToolCall, ctx: DispatchContext): Promise<Plan> {
  deps.emit({
    type: 'tool.requested',
    sessionId: ctx.sessionId,
    turnId: ctx.turnId,
    durable: true,
    call,
  });

  if (ctx.signal.aborted) {
    return { kind: 'result', call, result: failure('aborted', '工具调用已取消') };
  }

  const spec = ctx.whitelist.find((item) => item.name === call.name);
  if (!spec) {
    return {
      kind: 'result',
      call,
      result: failure('tool_not_allowed', `工具 ${call.name} 不在本轮白名单内`),
    };
  }
  const resolved = deps.registry.resolveToolWithOwner(call.name);
  if (!resolved) {
    return {
      kind: 'result',
      call,
      result: failure('tool_unavailable', `工具 ${call.name} 已卸载或不可用`),
    };
  }
  const { tool } = resolved;

  const validation = validateInput(tool.inputSchema, call.input);
  if (validation) return { kind: 'result', call, result: validation };

  const outcome = await deps.hooks.decideToolBefore(
    { call, tool: spec },
    hookContext(ctx),
  );
  deps.emit({
    type: 'tool.decided',
    sessionId: ctx.sessionId,
    turnId: ctx.turnId,
    durable: true,
    callId: call.id,
    name: call.name,
    decision: outcome.decision,
    source: outcome.source,
  });

  if (outcome.decision.action === 'deny') {
    return {
      kind: 'result',
      call,
      result: failure('permission_denied', outcome.decision.reason),
    };
  }

  if (outcome.decision.action === 'ask') {
    const approval = await requestApproval(deps, tool, spec, call, ctx);
    await deps.hooks.run(
      'approval.resolved',
      { call, tool: spec, approval },
      hookContext(ctx),
    );
    if (!approval.allowed) {
      return {
        kind: 'result',
        call,
        result: failure('permission_denied', approval.reason ?? '用户拒绝'),
      };
    }
    if (ctx.signal.aborted) {
      return { kind: 'result', call, result: failure('aborted', '审批后工具调用已取消') };
    }
  }

  return {
    kind: 'tool',
    tool,
    owner: resolved.owner,
    spec,
    call,
    readOnly: tool.annotations?.readOnly === true,
  };
}

function validateInput(schema: JsonSchema, input: unknown): ToolResult | undefined {
  const acceptsString = Array.isArray(schema.type)
    ? schema.type.includes('string')
    : schema.type === 'string';
  if (typeof input === 'string' && !acceptsString) {
    return failure('invalid_json', '工具参数不是合法 JSON');
  }
  const issues = validateValue(schema, input);
  if (issues.length === 0) return undefined;
  const detail = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
  return failure('invalid_input', `工具参数校验失败（${detail}）`);
}

async function requestApproval(
  deps: DispatchDeps,
  tool: Tool,
  spec: ToolSpec,
  call: ToolCall,
  ctx: DispatchContext,
): Promise<ApprovalResponse> {
  let preview: ToolPreview | undefined;
  if (tool.preview) {
    try {
      preview = await tool.preview(call.input, {
        sessionId: ctx.sessionId,
        callId: call.id,
        cwd: ctx.cwd,
        signal: ctx.signal,
        log: ctx.log,
      });
    } catch (err) {
      ctx.log.warn(`工具预览失败: ${call.name}`, { error: err });
    }
  }
  const request: ApprovalRequest = {
    sessionId: ctx.sessionId,
    turnId: ctx.turnId,
    callId: call.id,
    tool: spec,
    input: call.input,
    ...(preview ? { preview } : {}),
    ...(spec.annotations?.risk ? { risk: spec.annotations.risk } : {}),
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const timeout = new Promise<ApprovalResponse>((resolve) => {
      timer = setTimeout(
        () => resolve({ allowed: false, reason: `审批超时（${deps.limits.approvalTimeoutMs}ms）` }),
        deps.limits.approvalTimeoutMs,
      );
    });
    const aborted = new Promise<ApprovalResponse>((resolve) => {
      onAbort = () => resolve({ allowed: false, reason: '审批随 turn 取消' });
      if (ctx.signal.aborted) onAbort();
      else ctx.signal.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([deps.approve(request, ctx.signal), timeout, aborted]);
  } catch (err) {
    return { allowed: false, reason: `审批不可用: ${errorMessage(err)}` };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) ctx.signal.removeEventListener('abort', onAbort);
  }
}

async function executeTool(
  deps: DispatchDeps,
  plan: ExecutablePlan,
  ctx: DispatchContext,
): Promise<ToolResult> {
  if (ctx.signal.aborted) return failure('aborted', '工具调用已取消');
  const operation = deps.operations?.begin(plan.owner, 'tool');
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = (): void => controller.abort(ctx.signal.reason);
  const onPluginAbort = (): void => controller.abort(operation?.signal.reason);
  ctx.signal.addEventListener('abort', onAbort, { once: true });
  operation?.signal.addEventListener('abort', onPluginAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  if (deps.limits.toolTimeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('tool timeout'));
    }, deps.limits.toolTimeoutMs);
  }

  const toolCtx: ToolContext = {
    sessionId: ctx.sessionId,
    callId: plan.call.id,
    cwd: ctx.cwd,
    signal: controller.signal,
    log: ctx.log,
  };

  try {
    if (controller.signal.aborted) return failure('aborted', '工具调用已取消');
    const result = await Promise.race([
      plan.tool.execute(plan.call.input, toolCtx),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(controller.signal.reason ?? new Error('aborted')),
          { once: true },
        );
      }),
    ]);
    if (timedOut) {
      return failure('tool_timeout', `工具 ${plan.call.name} 执行超时（${deps.limits.toolTimeoutMs}ms）`);
    }
    return truncateResult(normalizeResult(result), deps.limits.maxToolOutputChars);
  } catch (err) {
    if (timedOut) {
      return failure('tool_timeout', `工具 ${plan.call.name} 执行超时（${deps.limits.toolTimeoutMs}ms）`);
    }
    if (operation?.signal.aborted) {
      return failure('aborted', `工具 ${plan.call.name} 随插件卸载中止`);
    }
    if (ctx.signal.aborted || isAbortError(err)) {
      return failure('aborted', '工具调用已取消');
    }
    return failure('tool_error', `工具 ${plan.call.name} 执行失败: ${errorMessage(err)}`);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    ctx.signal.removeEventListener('abort', onAbort);
    operation?.signal.removeEventListener('abort', onPluginAbort);
    operation?.end();
  }
}

function normalizeResult(result: ToolResult): ToolResult {
  const content = typeof result.content === 'string' ? result.content : String(result.content);
  return {
    content,
    ...(result.isError === true ? { isError: true } : {}),
    ...(result.data === undefined ? {} : { data: result.data }),
  };
}

export function truncateResult(result: ToolResult, maxChars: number): ToolResult {
  if (maxChars <= 0 || result.content.length <= maxChars) return result;
  const omitted = result.content.length - maxChars;
  return {
    ...result,
    content: `${result.content.slice(0, maxChars)}\n\n[... 已截断 ${omitted} 个字符]`,
  };
}

function failure(code: string, message: string): ToolResult {
  return { content: `[${code}] ${message}`, isError: true };
}

function hookContext(ctx: DispatchContext): HookContext {
  return {
    sessionId: ctx.sessionId,
    turnId: ctx.turnId,
    signal: ctx.signal,
    log: ctx.log,
  };
}
