/** 会话状态折叠：durable 快照 + 实时事件 → 可渲染状态。纯函数，便于测试。 */

import type {
  ApprovalView,
  Message,
  SessionEvent,
  SessionSnapshot,
  SessionStatus,
  SessionSummary,
} from './types.js';

export type ToolStatus = 'streaming' | 'requested' | 'running' | 'done' | 'error';

export interface LiveTool {
  id: string;
  name: string;
  input?: unknown;
  inputJson: string;
  status: ToolStatus;
  result?: string;
  decision?: string;
}

export interface LiveTurn {
  turnId: string;
  text: string;
  reasoning: string;
  tools: LiveTool[];
}

export interface ClientSessionState {
  id: string;
  cwd: string;
  model: string;
  status: SessionStatus;
  seq: number;
  messages: Message[];
  live?: LiveTurn;
  pendingApproval?: ApprovalView;
}

export interface CreateSessionStateInput {
  id: string;
  cwd?: string;
  model?: string;
  snapshot?: SessionSnapshot;
}

export function createSessionState(input: CreateSessionStateInput): ClientSessionState {
  const snapshot = input.snapshot;
  return {
    id: input.id,
    cwd: input.cwd ?? '',
    model: input.model ?? '',
    status: snapshot?.status ?? 'idle',
    seq: snapshot?.seq ?? 0,
    messages: snapshot ? [...snapshot.messages] : [],
    ...(snapshot?.pendingApproval ? { pendingApproval: snapshot.pendingApproval } : {}),
  };
}

/**
 * 合并会话列表与当前会话：新建会话的 session.created 可能尚未落盘，
 * session.list 会暂时缺少它；UI 不能因此把当前会话从侧栏丢掉。
 */
export function mergeSessionSummaries(
  listed: readonly SessionSummary[],
  current: { id: string; cwd: string; model: string } | undefined,
  previous: readonly SessionSummary[],
  now: number,
): SessionSummary[] {
  const next = [...listed];
  if (current && !next.some((item) => item.id === current.id)) {
    const known = previous.find((item) => item.id === current.id);
    next.push(
      known ?? {
        id: current.id,
        cwd: current.cwd,
        model: current.model,
        createdAt: now,
        updatedAt: now,
      },
    );
  }
  return next.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function applySessionEvent(
  state: ClientSessionState,
  event: SessionEvent,
): ClientSessionState {
  if (event.sessionId !== state.id) return state;
  // 协议要求客户端按 seq 去重；snapshot 是 seq 时刻的状态，之后从 seq+1 推送。
  if (typeof event.seq === 'number') {
    if (event.seq <= state.seq) return state;
    state = { ...state, seq: event.seq };
  }

  switch (event.type) {
    case 'session.created':
      return {
        ...state,
        ...(event.cwd !== undefined ? { cwd: event.cwd } : {}),
        ...(event.model !== undefined ? { model: event.model } : {}),
      };
    case 'session.model.changed':
      return event.model !== undefined ? { ...state, model: event.model } : state;
    case 'turn.started': {
      // 与内核折叠一致：turn.started 折叠为用户消息。
      const userText = event.input?.text ?? '';
      const messages = userText
        ? [...state.messages, { role: 'user' as const, blocks: [{ type: 'text' as const, text: userText }] }]
        : state.messages;
      return {
        ...state,
        status: 'running',
        messages,
        live: {
          turnId: event.turnId ?? '',
          text: '',
          reasoning: '',
          tools: [],
        },
      };
    }
    case 'text.delta':
      return updateLive(state, (live) => ({
        ...live,
        text: live.text + (event.delta ?? ''),
      }), event.turnId);
    case 'reasoning.delta':
      return updateLive(state, (live) => ({
        ...live,
        reasoning: live.reasoning + (event.delta ?? ''),
      }), event.turnId);
    case 'tool_call.start': {
      const id = event.id ?? `call-${String(event.index ?? 0)}`;
      return updateLive(
        state,
        (live) => ({
          ...live,
          tools: upsertTool(live.tools, id, event.name ?? 'tool', { status: 'streaming' }),
        }),
        event.turnId,
      );
    }
    case 'tool_call.delta': {
      const id = event.id ?? `call-${String(event.index ?? 0)}`;
      return updateLive(
        state,
        (live) => {
          const existing = live.tools.find((tool) => tool.id === id);
          const tools = existing
            ? live.tools.map((tool) =>
                tool.id === id ? { ...tool, inputJson: tool.inputJson + (event.json ?? '') } : tool,
              )
            : [
                ...live.tools,
                {
                  id,
                  name: event.name ?? 'tool',
                  inputJson: event.json ?? '',
                  status: 'streaming' as const,
                },
              ];
          return { ...live, tools };
        },
        event.turnId,
      );
    }
    case 'tool.requested': {
      const call = event.call;
      if (!call) return state;
      return updateLive(
        state,
        (live) => ({
          ...live,
          tools: upsertTool(live.tools, call.id, call.name, {
            input: call.input,
            status: 'requested',
          }),
        }),
        event.turnId,
      );
    }
    case 'tool.decided': {
      const id = event.callId ?? '';
      if (!id) return state;
      const action = event.decision?.action;
      return updateLive(state, (live) => ({
        ...live,
        tools: live.tools.map((tool) => {
          if (tool.id !== id) return tool;
          if (action === 'allow') return { ...tool, status: 'running', decision: 'allow' };
          if (action === 'deny') {
            return {
              ...tool,
              status: 'error',
              decision: 'deny',
              result: event.decision?.reason ?? '已拒绝',
            };
          }
          return { ...tool, decision: 'ask' };
        }),
      }));
    }
    case 'tool.completed': {
      const id = event.callId ?? '';
      if (!id) return state;
      // 内核折叠规则：tool.completed 直接折叠为一条 tool 消息。
      const withResult: ClientSessionState = {
        ...state,
        messages: [
          ...state.messages,
          {
            role: 'tool',
            blocks: [
              {
                type: 'tool_result',
                callId: id,
                content: event.content ?? '',
                ...(event.isError ? { isError: true } : {}),
              },
            ],
          },
        ],
      };
      return updateLive(withResult, (live) => ({
        ...live,
        tools: live.tools.map((tool) =>
          tool.id === id
            ? {
                ...tool,
                status: event.isError ? 'error' : 'done',
                result: event.content ?? '',
              }
            : tool,
        ),
      }));
    }
    case 'message.committed': {
      if (!event.message) return state;
      const message = event.message;
      if (message.role === 'assistant' && state.live) {
        return {
          ...state,
          messages: [...state.messages, message],
          live: { ...state.live, text: '', reasoning: '' },
        };
      }
      return { ...state, messages: [...state.messages, message] };
    }
    case 'turn.finished': {
      const status: SessionStatus =
        event.reason === 'aborted' || event.reason === 'error' ? 'interrupted' : 'idle';
      return {
        ...state,
        status,
        live: undefined,
        pendingApproval: undefined,
      };
    }
    default:
      return state;
  }
}

export function setPendingApproval(
  state: ClientSessionState,
  approval: ApprovalView | undefined,
): ClientSessionState {
  if (approval === undefined) {
    const { pendingApproval: _removed, ...rest } = state;
    return rest;
  }
  return { ...state, pendingApproval: approval };
}

function updateLive(
  state: ClientSessionState,
  update: (live: LiveTurn) => LiveTurn,
  turnId?: string,
): ClientSessionState {
  const live = state.live ?? { turnId: turnId ?? '', text: '', reasoning: '', tools: [] };
  return {
    ...state,
    status: state.status === 'idle' ? 'running' : state.status,
    live: update(live),
  };
}

function upsertTool(
  tools: readonly LiveTool[],
  id: string,
  name: string,
  patch: Partial<LiveTool>,
): LiveTool[] {
  const index = tools.findIndex((tool) => tool.id === id);
  if (index === -1) {
    return [
      ...tools,
      {
        id,
        name,
        inputJson: '',
        status: 'streaming',
        ...patch,
      },
    ];
  }
  const next = [...tools];
  const existing = tools[index];
  if (existing) next[index] = { ...existing, name, ...patch };
  return next;
}
