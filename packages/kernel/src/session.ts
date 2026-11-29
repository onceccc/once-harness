/** 会话：由 durable 事件折叠出的消息历史 + 当前 turn 的瞬时状态。 */

import type { KnownEvent, StoredEvent } from './events.js';
import type { ContextDraft } from './hooks.js';
import {
  cloneMessage,
  type ContentBlock,
  type Message,
  type SessionStatus,
  type SessionView,
} from './messages.js';
import type { ToolSpec } from './tool.js';

interface FoldState {
  messages: Message[];
  status: SessionStatus;
  lastSeq: number;
  currentTurnId?: string;
  cwd?: string;
  model?: string;
}

export interface SessionFallback {
  id?: string;
  cwd?: string;
  model?: string;
}

export function foldSessionEvents(events: readonly StoredEvent[]): FoldState {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const state: FoldState = { messages: [], status: 'idle', lastSeq: 0 };
  let metaSeen = false;
  for (const event of ordered) {
    state.lastSeq = Math.max(state.lastSeq, event.seq);
    switch (event.type) {
      case 'session.created': {
        const created = extractEvent(event, 'session.created');
        if (!created) break;
        if (!metaSeen) {
          state.cwd = created.cwd;
          state.model = created.model;
          state.status = 'idle';
          metaSeen = true;
        }
        break;
      }
      case 'session.model.changed': {
        const changed = extractEvent(event, 'session.model.changed');
        if (!changed) break;
        state.model = changed.model;
        break;
      }
      case 'turn.started': {
        const started = extractEvent(event, 'turn.started');
        if (!started) break;
        state.messages.push({
          role: 'user',
          blocks: [{ type: 'text', text: started.input.text }],
        });
        state.status = 'running';
        state.currentTurnId = started.turnId;
        break;
      }
      case 'message.committed': {
        const committed = extractEvent(event, 'message.committed');
        if (!committed) break;
        state.messages.push(cloneMessage(committed.message));
        break;
      }
      case 'tool.completed': {
        const completed = extractEvent(event, 'tool.completed');
        if (!completed) break;
        state.messages.push({
          role: 'tool',
          blocks: [
            {
              type: 'tool_result',
              callId: completed.callId,
              content: completed.content,
              isError: completed.isError,
            },
          ],
        });
        break;
      }
      case 'turn.finished': {
        const finished = extractEvent(event, 'turn.finished');
        if (!finished) break;
        state.status = finished.reason === 'aborted' || finished.reason === 'error' ? 'interrupted' : 'idle';
        state.currentTurnId = undefined;
        break;
      }
      default:
        break;
    }
  }
  repairHalfTurn(state);
  return state;
}

/**
 * 半截 turn 修复：最后的 assistant 工具调用没有对应结果时，补一条错误结果。
 * 只修复内存中的历史，不改写事件日志，也不自动重新执行工具。
 */
function repairHalfTurn(state: FoldState): void {
  if (state.status !== 'running') return;
  state.status = 'interrupted';
  state.currentTurnId = undefined;
  let assistantIndex = -1;
  for (let index = state.messages.length - 1; index >= 0; index--) {
    const message = state.messages[index];
    if (message?.role === 'assistant') {
      assistantIndex = index;
      break;
    }
  }
  if (assistantIndex < 0) return;
  const assistant = state.messages[assistantIndex];
  if (!assistant) return;
  const callIds = assistant.blocks
    .filter((block): block is Extract<ContentBlock, { type: 'tool_call' }> => block.type === 'tool_call')
    .map((block) => block.id);
  if (callIds.length === 0) return;
  const answered = new Set<string>();
  for (let index = assistantIndex + 1; index < state.messages.length; index++) {
    const message = state.messages[index];
    if (!message) continue;
    for (const block of message.blocks) {
      if (block.type === 'tool_result') answered.add(block.callId);
    }
  }
  for (const callId of callIds) {
    if (answered.has(callId)) continue;
    state.messages.push({
      role: 'tool',
      blocks: [
        {
          type: 'tool_result',
          callId,
          content: '会话在工具执行前中断',
          isError: true,
        },
      ],
    });
  }
}

export class Session {
  readonly id: string;
  readonly cwd: string;
  model: string;
  private messages: Message[] = [];
  private status: SessionStatus = 'idle';
  private seq = 0;
  private turnId: string | undefined;

  constructor(meta: { id: string; cwd: string; model: string }) {
    this.id = meta.id;
    this.cwd = meta.cwd;
    this.model = meta.model;
  }

  static replay(events: readonly StoredEvent[], fallback: SessionFallback = {}): Session {
    const folded = foldSessionEvents(events);
    const id = events[0]?.sessionId || fallback.id;
    const cwd = folded.cwd ?? fallback.cwd;
    const model = folded.model ?? fallback.model;
    if (!id || !cwd || !model) {
      throw new Error('replay 需要 session.created 事件或完整的 fallback（id/cwd/model）');
    }
    const session = new Session({ id, cwd, model });
    session.messages = folded.messages;
    session.status = folded.status;
    session.seq = folded.lastSeq;
    session.turnId = folded.currentTurnId;
    return session;
  }

  apply(event: StoredEvent): void {
    this.seq = Math.max(this.seq, event.seq);
    switch (event.type) {
      case 'session.created':
        break;
      case 'session.model.changed': {
        const changed = extractEvent(event, 'session.model.changed');
        if (!changed) break;
        this.model = changed.model;
        break;
      }
      case 'turn.started': {
        const started = extractEvent(event, 'turn.started');
        if (!started) break;
        this.messages.push({
          role: 'user',
          blocks: [{ type: 'text', text: started.input.text }],
        });
        this.status = 'running';
        this.turnId = started.turnId;
        break;
      }
      case 'message.committed': {
        const committed = extractEvent(event, 'message.committed');
        if (!committed) break;
        this.messages.push(cloneMessage(committed.message));
        break;
      }
      case 'tool.completed': {
        const completed = extractEvent(event, 'tool.completed');
        if (!completed) break;
        this.messages.push({
          role: 'tool',
          blocks: [
            {
              type: 'tool_result',
              callId: completed.callId,
              content: completed.content,
              isError: completed.isError,
            },
          ],
        });
        break;
      }
      case 'turn.finished': {
        const finished = extractEvent(event, 'turn.finished');
        if (!finished) break;
        this.status = finished.reason === 'aborted' || finished.reason === 'error' ? 'interrupted' : 'idle';
        this.turnId = undefined;
        break;
      }
      default:
        break;
    }
  }

  view(): SessionView {
    return {
      id: this.id,
      cwd: this.cwd,
      model: this.model,
      messages: this.messages.map(cloneMessage),
      status: this.status,
    };
  }

  get isRunning(): boolean {
    return this.status === 'running';
  }

  get activeTurnId(): string | undefined {
    return this.turnId;
  }

  get lastSeq(): number {
    return this.seq;
  }

  buildContextDraft(tools: readonly ToolSpec[]): ContextDraft {
    return {
      system: [],
      cwd: this.cwd,
      messages: this.messages.map(cloneMessage),
      tools: tools.map((tool) => ({
        ...tool,
        ...(tool.annotations ? { annotations: { ...tool.annotations } } : {}),
      })),
    };
  }
}

export function textFromView(view: SessionView): string {
  return view.messages
    .flatMap((message) => message.blocks)
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

type EventOf<T extends KnownEvent['type']> = Extract<KnownEvent, { type: T }>;

function extractEvent<T extends KnownEvent['type']>(
  event: StoredEvent,
  type: T,
): EventOf<T> | undefined {
  if (event.type !== type) return undefined;
  return event as EventOf<T>;
}
