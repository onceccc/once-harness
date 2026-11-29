/** 把折叠状态摊平成消息 / 工具卡序列；工具结果按 callId 回填到对应工具卡。 */

import type { ClientSessionState, LiveTool, ToolStatus } from './state.js';
import type { ContentBlock } from './types.js';

export interface ToolCard {
  callId: string;
  name: string;
  input?: unknown;
  inputJson: string;
  status: ToolStatus;
  result?: string;
  decision?: string;
}

export type TimelineEntry =
  | { kind: 'user'; key: string; text: string }
  | {
      kind: 'assistant';
      key: string;
      text: string;
      reasoning: string;
      streaming: boolean;
    }
  | { kind: 'tool'; key: string; card: ToolCard };

export function buildTimeline(state: ClientSessionState): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const cards = new Map<string, ToolCard>();
  const live = new Map<string, LiveTool>();
  for (const tool of state.live?.tools ?? []) live.set(tool.id, tool);

  state.messages.forEach((message, index) => {
    if (message.role === 'user') {
      const text = joinText(message.blocks, 'text');
      if (text.trim() !== '') entries.push({ kind: 'user', key: `m-${index}`, text });
      return;
    }
    if (message.role === 'assistant') {
      const text = joinText(message.blocks, 'text');
      const reasoning = joinText(message.blocks, 'reasoning');
      if (text.trim() !== '' || reasoning.trim() !== '') {
        entries.push({
          kind: 'assistant',
          key: `m-${index}`,
          text,
          reasoning,
          streaming: false,
        });
      }
      for (const block of message.blocks) {
        if (block.type !== 'tool_call') continue;
        const active = live.get(block.id);
        const card: ToolCard = {
          callId: block.id,
          name: block.name,
          input: block.input,
          inputJson: active?.inputJson || stringifyInput(block.input),
          status: active?.status ?? 'requested',
          ...(active?.result !== undefined ? { result: active.result } : {}),
          ...(active?.decision !== undefined ? { decision: active.decision } : {}),
        };
        cards.set(block.id, card);
        entries.push({ kind: 'tool', key: `c-${block.id}`, card });
      }
      return;
    }
    for (const block of message.blocks) {
      if (block.type !== 'tool_result') continue;
      const existing = cards.get(block.callId);
      if (existing) {
        existing.status = block.isError ? 'error' : 'done';
        existing.result = block.content;
        continue;
      }
      const active = live.get(block.callId);
      const card: ToolCard = {
        callId: block.callId,
        name: '工具结果',
        ...(active?.input !== undefined ? { input: active.input } : {}),
        inputJson: active?.inputJson || '',
        status: block.isError ? 'error' : 'done',
        result: block.content,
        ...(active?.decision !== undefined ? { decision: active.decision } : {}),
      };
      cards.set(block.callId, card);
      entries.push({ kind: 'tool', key: `c-${block.callId}`, card });
    }
  });

  const liveTurn = state.live;
  if (liveTurn) {
    if (liveTurn.text.trim() !== '' || liveTurn.reasoning.trim() !== '') {
      entries.push({
        kind: 'assistant',
        key: `live-${liveTurn.turnId}`,
        text: liveTurn.text,
        reasoning: liveTurn.reasoning,
        streaming: true,
      });
    }
    for (const tool of liveTurn.tools) {
      if (cards.has(tool.id)) continue;
      const card: ToolCard = {
        callId: tool.id,
        name: tool.name,
        ...(tool.input !== undefined ? { input: tool.input } : {}),
        inputJson: tool.inputJson || stringifyInput(tool.input),
        status: tool.status,
        ...(tool.result !== undefined ? { result: tool.result } : {}),
        ...(tool.decision !== undefined ? { decision: tool.decision } : {}),
      };
      cards.set(tool.id, card);
      entries.push({ kind: 'tool', key: `c-${tool.id}`, card });
    }
  }

  return entries;
}

export function countToolCards(entries: readonly TimelineEntry[]): number {
  return entries.filter((entry) => entry.kind === 'tool').length;
}

export function assistantTextOf(entries: readonly TimelineEntry[]): string {
  return entries
    .filter((entry): entry is Extract<TimelineEntry, { kind: 'assistant' }> => entry.kind === 'assistant')
    .map((entry) => entry.text)
    .join('\n');
}

function joinText(blocks: readonly ContentBlock[], type: 'text' | 'reasoning'): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === type) parts.push(block.text);
  }
  return parts.join('\n');
}

function stringifyInput(input: unknown): string {
  if (input === undefined) return '';
  try {
    return JSON.stringify(input, null, 2) ?? '';
  } catch {
    return String(input);
  }
}
