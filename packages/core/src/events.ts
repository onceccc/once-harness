import type { Decision } from './policy';
import type { ToolCall, ToolResult, Usage } from './types';

export type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'max_steps' | 'aborted';

/**
 * 系统内唯一事实来源。
 *
 * 事件同时服务于：界面渲染、审计日志、会话恢复、回放调试。
 * 新增事件必须使用新的 `type` 字面量，禁止修改既有字段语义——否则旧日志无法回放。
 */
export type HarnessEvent =
  | { type: 'turn.started'; agentId: string; turnId: string }
  | { type: 'assistant.delta'; turnId: string; text: string }
  | { type: 'assistant.reasoning'; turnId: string; text: string }
  | { type: 'tool.requested'; turnId: string; call: ToolCall }
  | { type: 'tool.decided'; turnId: string; callId: string; decision: Decision }
  | {
      type: 'tool.completed';
      turnId: string;
      callId: string;
      toolName: string;
      result: ToolResult;
      durationMs: number;
    }
  | {
      type: 'context.compacted';
      turnId: string;
      beforeTokens: number;
      afterTokens: number;
      droppedMessages: number;
    }
  | { type: 'turn.finished'; turnId: string; usage: Usage; stopReason: StopReason }
  | { type: 'turn.failed'; turnId: string; error: string };

export type EventSink = (event: HarnessEvent) => void;
