import type {
  Approver,
  Decision,
  ExecutedTool,
  HookContext,
  Hooks,
  Policy,
  Tool,
  ToolCall,
  ToolContext,
  ToolExecutor,
  ToolResult,
} from '@once-harness/core';
import { defaultSummary } from '@once-harness/core';
import { DefaultPolicy, riskOf } from './policy';
import type { ToolRegistry } from './registry';
import { validateInput } from './validate';

export interface DefaultToolExecutorOptions {
  registry: ToolRegistry;
  approver: Approver;
  policy?: Policy;
  /** 单个工具的执行超时，超时后通过 AbortSignal 通知工具自行清理。 */
  defaultTimeoutMs?: number;
  /** 回灌给模型的结果长度上限，避免一次工具输出撑爆上下文。 */
  maxResultChars?: number;
  /** 生命周期钩子，可在审批前改参数或拒绝，执行后改写结果。 */
  hooks?: Hooks;
}

interface Batch {
  parallel: boolean;
  calls: ToolCall[];
}

/**
 * 默认工具执行器。
 *
 * 职责边界：参数校验、权限判定、并发编排、超时、结果截断。
 * 不负责：工具实现本身、事件持久化（由 store 订阅事件完成）。
 */
export class DefaultToolExecutor implements ToolExecutor {
  private readonly registry: ToolRegistry;
  private readonly policy: Policy;
  private readonly approver: Approver;
  private readonly defaultTimeoutMs: number;
  private readonly maxResultChars: number;
  private readonly hooks: Hooks | undefined;

  constructor(options: DefaultToolExecutorOptions) {
    this.registry = options.registry;
    this.policy = options.policy ?? new DefaultPolicy();
    this.approver = options.approver;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 120_000;
    this.maxResultChars = options.maxResultChars ?? 30_000;
    this.hooks = options.hooks;
  }

  async runAll(calls: ToolCall[], context: ToolContext): Promise<ExecutedTool[]> {
    const results = new Map<string, ExecutedTool>();

    for (const batch of this.batch(calls)) {
      if (batch.parallel) {
        const settled = await Promise.all(batch.calls.map((call) => this.runOne(call, context)));
        for (const item of settled) results.set(item.call.id, item);
        continue;
      }
      for (const call of batch.calls) {
        results.set(call.id, await this.runOne(call, context));
      }
    }

    // 按模型给出的原始顺序回灌，避免并行执行打乱顺序影响模型理解。
    const ordered: ExecutedTool[] = [];
    for (const call of calls) {
      const item = results.get(call.id);
      if (item) ordered.push(item);
    }
    return ordered;
  }

  /**
   * 连续的同类型调用合并为一批：只读工具可并行，写操作串行。
   * 保守策略——只有当工具显式声明 parallel 才放行并发。
   */
  private batch(calls: ToolCall[]): Batch[] {
    const batches: Batch[] = [];
    for (const call of calls) {
      const tool: Tool | undefined = this.registry.get(call.name);
      const parallel = tool?.concurrency === 'parallel';
      const last = batches[batches.length - 1];
      if (parallel && last?.parallel === true) {
        last.calls.push(call);
      } else {
        batches.push({ parallel, calls: [call] });
      }
    }
    return batches;
  }

  private async runOne(call: ToolCall, context: ToolContext): Promise<ExecutedTool> {
    const startedAt = Date.now();
    const finish = (result: ToolResult): ExecutedTool => ({
      call,
      result: this.clip(result),
      durationMs: Date.now() - startedAt,
    });

    const tool = this.registry.get(call.name);
    if (!tool) {
      return finish({
        content: `未知工具：${call.name}。请只使用系统提示中列出的工具。`,
        isError: true,
      });
    }

    const validation = validateInput(tool.spec.inputSchema, call.input);
    if (!validation.ok) {
      return finish({
        content: `参数校验未通过：\n- ${validation.errors.join('\n- ')}`,
        isError: true,
      });
    }

    const hookContext: HookContext = {
      agentId: context.agentId,
      turnId: context.turnId,
      cwd: context.cwd,
    };

    // 钩子必须早于 policy：它可能修改参数，而审批内容需要反映真正的参数。
    let effectiveCall: ToolCall = call;
    let input: Record<string, unknown> = validation.value;

    const before = await this.applyBeforeHook(call, hookContext);
    if (before.kind === 'deny') {
      return finish({ content: `已被钩子拒绝：${before.reason}`, isError: true });
    }
    if (before.kind === 'modify') {
      const revalidated = validateInput(tool.spec.inputSchema, before.input);
      if (!revalidated.ok) {
        return finish({
          content: `钩子修改后的参数不合法：\n- ${revalidated.errors.join('\n- ')}`,
          isError: true,
        });
      }
      input = revalidated.value;
      effectiveCall = { ...call, input };
    }

    const risk = riskOf(tool.risk);
    const summary = tool.summarize?.(input) ?? defaultSummary(call.name, input);

    let decision: Decision = await this.policy.decide(effectiveCall, { risk, summary });
    if (decision.kind === 'ask') {
      const approved = await this.approver.request(decision.request);
      decision = approved
        ? { kind: 'allow' }
        : { kind: 'deny', reason: '用户拒绝了该操作' };
    }
    context.emit({ type: 'tool.decided', turnId: context.turnId, callId: call.id, decision });

    if (decision.kind === 'deny') {
      return finish({ content: `操作被拒绝：${decision.reason}`, isError: true });
    }

    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    const toolContext: ToolContext = {
      agentId: context.agentId,
      turnId: context.turnId,
      cwd: context.cwd,
      shell: context.shell,
      signal: controller.signal,
      emit: (event) => context.emit(event),
    };

    const execution = tool.execute(input, toolContext);
    // 竞速失败时执行仍可能在后台继续，必须先挂一个 handler，
    // 否则其后续 rejection 会变成 unhandledRejection 直接崩掉进程。
    execution.catch(() => undefined);

    /**
     * 超时与中断的兜底。
     *
     * 仅靠 abort 信号是不够的：工具若忽略 signal，`await` 会永久挂起，
     * 整个 Agent 卡死。因此必须用竞速强制内核拿回控制权，
     * 同时仍然发出 abort 让守规矩的工具（如 bash）清理子进程。
     */
    const guard = new Promise<never>((_resolve, reject) => {
      if (context.signal.aborted) {
        reject(new Error('__aborted__'));
        return;
      }
      onAbort = (): void => {
        controller.abort();
        reject(new Error('__aborted__'));
      };
      context.signal.addEventListener('abort', onAbort, { once: true });

      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error('__timeout__'));
      }, this.defaultTimeoutMs);
    });

    try {
      const result = await Promise.race([execution, guard]);
      return finish(await this.applyAfterHook(effectiveCall, result, hookContext));
    } catch (error) {
      if (timedOut) {
        return finish({ content: `工具执行超时（${this.defaultTimeoutMs}ms），已中止`, isError: true });
      }
      if (context.signal.aborted) {
        return finish({ content: '工具执行被中断', isError: true });
      }
      const message = error instanceof Error ? error.message : String(error);
      return finish({ content: `工具执行异常：${message}`, isError: true });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort) context.signal.removeEventListener('abort', onAbort);
    }
  }

  private async applyBeforeHook(
    call: ToolCall,
    context: HookContext,
  ): Promise<{ kind: 'continue' } | { kind: 'modify'; input: unknown } | { kind: 'deny'; reason: string }> {
    if (!this.hooks?.onToolBefore) return { kind: 'continue' };
    try {
      const decision = await this.hooks.onToolBefore(call, context);
      if (decision.action === 'deny') return { kind: 'deny', reason: decision.reason };
      if (decision.action === 'modify') return { kind: 'modify', input: decision.input };
      return { kind: 'continue' };
    } catch {
      // 扩展代码的缺陷不应阻断主流程，降级为「无钩子」。
      return { kind: 'continue' };
    }
  }

  private async applyAfterHook(call: ToolCall, result: ToolResult, context: HookContext): Promise<ToolResult> {
    if (!this.hooks?.onToolAfter) return result;
    try {
      const next = await this.hooks.onToolAfter(call, result, context);
      return next ?? result;
    } catch {
      return result;
    }
  }

  private clip(result: ToolResult): ToolResult {
    if (result.content.length <= this.maxResultChars) return result;
    return {
      ...result,
      content: `${result.content.slice(0, this.maxResultChars)}\n…（输出过长，已截断）`,
    };
  }
}
