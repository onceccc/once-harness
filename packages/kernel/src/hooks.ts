/** 类型化钩子总线：插件介入生命周期的唯一入口。 */

import type { Message, SessionView, TurnEndReason, Usage, UserInput } from './messages.js';
import type { PluginOperations } from './operations.js';
import type { PromptSection } from './provider.js';
import type { ToolCall, ToolResult, ToolSpec } from './tool.js';
import { silentLogger, type Logger } from './utils.js';

export type Decision =
  | { action: 'allow' }
  | { action: 'ask'; reason: string }
  | { action: 'deny'; reason: string };

export interface ApprovalResponse {
  allowed: boolean;
  scope?: 'once' | 'session';
  reason?: string;
}

export interface ContextDraft {
  system: PromptSection[];
  messages: Message[];
  tools: ToolSpec[];
  cwd?: string;
}

export interface HookMap {
  'session.start': { session: SessionView };
  'session.end': { session: SessionView };
  'turn.start': { session: SessionView; turnId: string; input: UserInput };
  'context.build': { draft: ContextDraft; model: string };
  'tool.before': { call: ToolCall; tool: ToolSpec };
  'tool.after': { call: ToolCall; tool: ToolSpec; result: ToolResult };
  'approval.resolved': { call: ToolCall; tool: ToolSpec; approval: ApprovalResponse };
  'turn.end': {
    session: SessionView;
    turnId: string;
    reason: TurnEndReason;
    usage?: Usage;
    error?: string;
  };
}

export type HookName = keyof HookMap;

export type HookResult<K extends HookName> = K extends 'tool.before' ? Decision | void : void;

export type HookHandler<K extends HookName> = (
  payload: HookMap[K],
  ctx: HookContext,
) => HookResult<K> | Promise<HookResult<K>>;

export interface HookContext {
  readonly sessionId: string;
  readonly turnId?: string;
  readonly signal?: AbortSignal;
  readonly log: Logger;
}

interface AnyHandler {
  (payload: unknown, ctx: HookContext): unknown | Promise<unknown>;
}

interface HookEntry {
  readonly owner: string;
  readonly name: HookName;
  readonly handler: AnyHandler;
  readonly priority: number;
  readonly order: number;
}

export interface DecisionOutcome {
  decision: Decision;
  source: 'hook' | 'default';
}

const ACTION_RANK: Record<Decision['action'], number> = { allow: 1, ask: 2, deny: 3 };

export class HookBus {
  private entries: HookEntry[] = [];
  private readonly pending = new Map<string, HookEntry[]>();
  private readonly suspended = new Set<string>();
  private order = 0;

  constructor(
    private readonly log: Logger = silentLogger,
    private readonly operations?: PluginOperations,
  ) {}

  beginStaging(owner: string): void {
    if (!this.pending.has(owner)) this.pending.set(owner, []);
  }

  register<K extends HookName>(
    owner: string,
    name: K,
    handler: HookHandler<K>,
    opts?: { priority?: number },
  ): () => void {
    const entry: HookEntry = {
      owner,
      name,
      handler: handler as AnyHandler,
      priority: opts?.priority ?? 0,
      order: this.order++,
    };
    const staging = this.pending.get(owner);
    if (staging) staging.push(entry);
    else this.insert(entry);
    return () => this.remove(entry);
  }

  commit(owner: string): void {
    const staged = this.pending.get(owner);
    if (!staged) return;
    this.pending.delete(owner);
    for (const entry of staged) this.insert(entry);
  }

  rollback(owner: string): void {
    this.pending.delete(owner);
  }

  revokeOwner(owner: string): void {
    this.pending.delete(owner);
    this.suspended.delete(owner);
    this.entries = this.entries.filter((entry) => entry.owner !== owner);
  }

  suspendOwner(owner: string, suspended: boolean): void {
    if (suspended) this.suspended.add(owner);
    else this.suspended.delete(owner);
  }

  isSuspended(owner: string): boolean {
    return this.suspended.has(owner);
  }

  /** 观察型钩子：顺序执行，异常只记日志。 */
  async run<K extends HookName>(name: K, payload: HookMap[K], ctx: HookContext): Promise<void> {
    for (const entry of this.snapshot(name)) {
      try {
        await this.invoke(entry, payload, ctx);
      } catch (err) {
        this.log.warn(`钩子执行失败: ${entry.name}`, { owner: entry.owner, error: err });
      }
    }
  }

  /** 决策型钩子：deny > ask > allow；异常 fail-closed。 */
  async decideToolBefore(payload: HookMap['tool.before'], ctx: HookContext): Promise<DecisionOutcome> {
    let aggregated: Decision | undefined;
    for (const entry of this.snapshot('tool.before')) {
      let decision: Decision | undefined;
      try {
        decision = (await this.invoke(entry, payload, ctx)) as Decision | undefined;
      } catch (err) {
        this.log.warn(`tool.before 钩子异常，按拒绝处理: ${entry.owner}`, { error: err });
        decision = { action: 'deny', reason: `策略插件异常（${entry.owner}）` };
      }
      if (!decision) continue;
      if (!aggregated || ACTION_RANK[decision.action] > ACTION_RANK[aggregated.action]) {
        aggregated = decision;
      }
    }
    if (!aggregated) return { decision: { action: 'ask', reason: '没有策略插件作出判定' }, source: 'default' };
    return { decision: aggregated, source: 'hook' };
  }

  private async invoke(entry: HookEntry, payload: unknown, ctx: HookContext): Promise<unknown> {
    const operation = this.operations?.begin(entry.owner, 'hook');
    try {
      return await entry.handler(payload, ctx);
    } finally {
      operation?.end();
    }
  }

  private snapshot(name: HookName): HookEntry[] {
    return this.entries.filter((entry) => entry.name === name && !this.suspended.has(entry.owner));
  }

  private insert(entry: HookEntry): void {
    this.entries.push(entry);
    this.entries.sort((a, b) => a.priority - b.priority || a.order - b.order);
  }

  private remove(entry: HookEntry): void {
    const staged = this.pending.get(entry.owner);
    if (staged) {
      const index = staged.indexOf(entry);
      if (index >= 0) staged.splice(index, 1);
      return;
    }
    const index = this.entries.indexOf(entry);
    if (index >= 0) this.entries.splice(index, 1);
  }
}
