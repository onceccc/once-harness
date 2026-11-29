/** 事件信封、事件类型与事件总线。durable 事件是状态唯一事实来源。 */

import type { Message, TurnEndReason, Usage, UserInput } from './messages.js';
import type { Decision } from './hooks.js';
import type { ToolCall } from './tool.js';
import { silentLogger, type Logger } from './utils.js';

export interface BaseEvent {
  readonly seq: number;
  readonly at: number;
  readonly sessionId: string;
  readonly turnId?: string;
  readonly durable: boolean;
  readonly type: string;
}

export interface SessionCreatedEvent extends BaseEvent {
  readonly type: 'session.created';
  readonly durable: true;
  readonly cwd: string;
  readonly model: string;
  readonly harnessVersion: string;
  readonly plugins: readonly string[];
}

export interface SessionModelChangedEvent extends BaseEvent {
  readonly type: 'session.model.changed';
  readonly durable: true;
  readonly model: string;
}

export interface TurnStartedEvent extends BaseEvent {
  readonly type: 'turn.started';
  readonly durable: true;
  readonly turnId: string;
  readonly input: UserInput;
}

export interface MessageCommittedEvent extends BaseEvent {
  readonly type: 'message.committed';
  readonly durable: true;
  readonly message: Message;
}

export interface ToolRequestedEvent extends BaseEvent {
  readonly type: 'tool.requested';
  readonly durable: true;
  readonly call: ToolCall;
}

export interface ToolDecidedEvent extends BaseEvent {
  readonly type: 'tool.decided';
  readonly durable: true;
  readonly callId: string;
  readonly name: string;
  readonly decision: Decision;
  readonly source: 'hook' | 'default';
}

export interface ToolCompletedEvent extends BaseEvent {
  readonly type: 'tool.completed';
  readonly durable: true;
  readonly callId: string;
  readonly name: string;
  readonly content: string;
  readonly isError: boolean;
}

export interface TurnFinishedEvent extends BaseEvent {
  readonly type: 'turn.finished';
  readonly durable: true;
  readonly reason: TurnEndReason;
  readonly usage?: Usage;
  readonly error?: string;
}

export interface TextDeltaEvent extends BaseEvent {
  readonly type: 'text.delta';
  readonly durable: false;
  readonly index: number;
  readonly delta: string;
}

export interface ReasoningDeltaEvent extends BaseEvent {
  readonly type: 'reasoning.delta';
  readonly durable: false;
  readonly index: number;
  readonly delta: string;
}

export interface ToolCallStartEvent extends BaseEvent {
  readonly type: 'tool_call.start';
  readonly durable: false;
  readonly index: number;
  readonly id: string;
  readonly name: string;
}

export interface ToolCallDeltaEvent extends BaseEvent {
  readonly type: 'tool_call.delta';
  readonly durable: false;
  readonly index: number;
  readonly id: string;
  readonly json: string;
}

export interface PluginEvent extends BaseEvent {
  readonly type: `plugin:${string}`;
  readonly data: unknown;
}

export type PluginStateName =
  | 'discovered'
  | 'loading'
  | 'active'
  | 'draining'
  | 'unloaded'
  | 'failed'
  | 'skipped';

/** 宿主级通知：插件启停/失败后推送，客户端据此刷新能力列表。 */
export interface PluginsChangedEvent extends BaseEvent {
  readonly type: 'plugins.changed';
  readonly sessionId: '';
  readonly durable: false;
  readonly id: string;
  readonly state: PluginStateName;
  readonly lastError?: string;
  readonly tools: readonly string[];
  readonly providers: readonly string[];
  readonly commands: readonly string[];
}

export type KnownEvent =
  | SessionCreatedEvent
  | SessionModelChangedEvent
  | TurnStartedEvent
  | MessageCommittedEvent
  | ToolRequestedEvent
  | ToolDecidedEvent
  | ToolCompletedEvent
  | TurnFinishedEvent
  | TextDeltaEvent
  | ReasoningDeltaEvent
  | ToolCallStartEvent
  | ToolCallDeltaEvent
  | PluginEvent
  | PluginsChangedEvent;

/** 旧日志或新版本事件：消费者必须忽略未知类型。仅出现在存储/重放边界。 */
export interface UnknownHarnessEvent extends BaseEvent {}

/** 实时事件总线只会产生已知事件；未知事件只从持久化日志读入。 */
export type HarnessEvent = KnownEvent;
export type StoredEvent = KnownEvent | UnknownHarnessEvent;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type EventInit = DistributiveOmit<KnownEvent, 'seq' | 'at'>;

export type EmitEvent = (init: EventInit) => HarnessEvent;

interface SubscriptionEntry {
  readonly owner: string;
  readonly handler: (event: HarnessEvent) => void;
}

/** 每个会话独立 seq；宿主级事件（sessionId 为空串）使用独立计数。 */
export class EventBus {
  private readonly seqBySession = new Map<string, number>();
  private hostSeq = 0;
  private readonly subscriptions: SubscriptionEntry[] = [];
  private readonly pending = new Map<string, SubscriptionEntry[]>();
  private readonly suspended = new Set<string>();
  private readonly now: () => number;
  private readonly log: Logger;

  constructor(opts?: { now?: () => number; log?: Logger }) {
    this.now = opts?.now ?? Date.now;
    this.log = opts?.log ?? silentLogger;
  }

  beginStaging(owner: string): void {
    if (!this.pending.has(owner)) this.pending.set(owner, []);
  }

  subscribe(owner: string, handler: (event: HarnessEvent) => void): () => void {
    const entry: SubscriptionEntry = { owner, handler };
    const staging = this.pending.get(owner);
    if (staging) staging.push(entry);
    else this.subscriptions.push(entry);
    return () => {
      const active = this.subscriptions.indexOf(entry);
      if (active >= 0) {
        this.subscriptions.splice(active, 1);
        return;
      }
      for (const list of this.pending.values()) {
        const index = list.indexOf(entry);
        if (index >= 0) {
          list.splice(index, 1);
          return;
        }
      }
    };
  }

  commit(owner: string): void {
    const staged = this.pending.get(owner);
    if (!staged) return;
    this.pending.delete(owner);
    this.subscriptions.push(...staged);
  }

  rollback(owner: string): void {
    this.pending.delete(owner);
  }

  revokeOwner(owner: string): void {
    this.pending.delete(owner);
    this.suspended.delete(owner);
    for (let index = this.subscriptions.length - 1; index >= 0; index--) {
      if (this.subscriptions[index]?.owner === owner) this.subscriptions.splice(index, 1);
    }
  }

  suspendOwner(owner: string, suspended: boolean): void {
    if (suspended) this.suspended.add(owner);
    else this.suspended.delete(owner);
  }

  emit(init: EventInit): HarnessEvent {
    let seq: number;
    if (init.sessionId) {
      seq = (this.seqBySession.get(init.sessionId) ?? 0) + 1;
      this.seqBySession.set(init.sessionId, seq);
    } else {
      seq = ++this.hostSeq;
    }
    const event = { ...init, seq, at: this.now() } as HarnessEvent;
    for (const entry of [...this.subscriptions]) {
      if (this.suspended.has(entry.owner)) continue;
      try {
        entry.handler(event);
      } catch (err) {
        this.log.warn('事件订阅者异常', { owner: entry.owner, error: err });
      }
    }
    return event;
  }

  lastSeq(sessionId: string): number {
    return this.seqBySession.get(sessionId) ?? 0;
  }

  restoreSeq(sessionId: string, seq: number): void {
    const current = this.seqBySession.get(sessionId) ?? 0;
    this.seqBySession.set(sessionId, Math.max(current, seq));
  }
}
