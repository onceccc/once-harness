/** 厂商无关的消息模型。 */

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; callId: string; content: string; isError?: boolean };

export interface Message {
  role: 'user' | 'assistant' | 'tool';
  blocks: ContentBlock[];
}

export type SessionStatus = 'idle' | 'running' | 'interrupted';

export interface SessionView {
  readonly id: string;
  readonly cwd: string;
  readonly model: string;
  readonly messages: readonly Message[];
  readonly status: SessionStatus;
}

export interface UserInput {
  text: string;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export type TurnEndReason = 'stop' | 'max_steps' | 'aborted' | 'error';

export function assistantText(message: Message): string {
  return message.blocks
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

export function cloneMessage(message: Message): Message {
  return {
    role: message.role,
    blocks: message.blocks.map((block) => cloneBlock(block)),
  };
}

function cloneBlock(block: ContentBlock): ContentBlock {
  switch (block.type) {
    case 'tool_call':
      return { ...block, input: block.input };
    case 'tool_result':
      return { ...block };
    default:
      return { ...block };
  }
}
