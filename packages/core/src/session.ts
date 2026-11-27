import type { Message } from './types';
import { messageTokens, newId } from './utils';

export interface SessionLimits {
  /** 单轮最大模型往返次数，防止失控循环。 */
  maxSteps: number;
  /** 上下文预算（估算 token）。 */
  maxContextTokens: number;
}

export const DEFAULT_LIMITS: SessionLimits = {
  maxSteps: 24,
  maxContextTokens: 120_000,
};

export interface SessionSnapshot {
  id: string;
  agentId: string;
  createdAt: number;
  limits: SessionLimits;
  messages: Message[];
}

export interface SessionOptions {
  /** 多 Agent 编排预留字段，本期恒为 'main'。 */
  agentId?: string;
  id?: string;
  limits?: Partial<SessionLimits>;
  messages?: Message[];
}

/**
 * 会话状态。
 *
 * 只能通过 append / replaceHistory 变更，且每次变更都应由事件驱动，
 * 以保证「状态 = 事件日志折叠」这一不变量不被破坏。
 */
export class Session {
  readonly id: string;
  readonly agentId: string;
  readonly createdAt: number;
  readonly limits: SessionLimits;

  private readonly history: Message[];

  constructor(options: SessionOptions = {}) {
    this.id = options.id ?? newId('ses');
    this.agentId = options.agentId ?? 'main';
    this.createdAt = Date.now();
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.history = options.messages ? [...options.messages] : [];
  }

  get messages(): readonly Message[] {
    return this.history;
  }

  get length(): number {
    return this.history.length;
  }

  append(message: Message): void {
    this.history.push(message);
  }

  /** 上下文压缩后整体替换历史，保留消息顺序。 */
  replaceHistory(next: Message[]): void {
    this.history.length = 0;
    this.history.push(...next);
  }

  tokenCount(): number {
    return this.history.reduce((total, message) => total + messageTokens(message), 0);
  }

  snapshot(): SessionSnapshot {
    return {
      id: this.id,
      agentId: this.agentId,
      createdAt: this.createdAt,
      limits: { ...this.limits },
      messages: structuredClone([...this.history]),
    };
  }

  static restore(snapshot: SessionSnapshot): Session {
    return new Session({
      id: snapshot.id,
      agentId: snapshot.agentId,
      limits: snapshot.limits,
      messages: snapshot.messages,
    });
  }
}
