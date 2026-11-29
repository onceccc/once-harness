/** M0 演示 Provider：不联网，按脚本返回「工具调用 → 最终文本」。 */

import type { ChatRequest, ContentBlock, Message, Plugin, Provider, ProviderEvent } from '@once/kernel';

export const MOCK_PROVIDER_ID = 'mock';
export const MOCK_MODEL_ID = 'scripted';

export function createMockProviderPlugin(): Plugin {
  let callCounter = 0;
  const provider: Provider = {
    id: MOCK_PROVIDER_ID,
    listModels: () => [
      {
        id: MOCK_MODEL_ID,
        contextWindow: 128_000,
        maxOutputTokens: 4_096,
        supportsTools: true,
      },
    ],
    isConfigured: () => false,
    async *stream(req, signal): AsyncIterable<ProviderEvent> {
      if (signal.aborted) throw abortError();

      const { userText, toolResults } = inspect(req.messages);
      if (toolResults.length > 0) {
        const reply = `已完成工具调用。结果：${toolResults.join(' | ')}`;
        yield* textEvents(reply);
        yield usageEvent(req);
        yield { type: 'finish', reason: 'stop' };
        return;
      }

      if (userText.trim() === '') {
        yield* textEvents('没有收到输入。');
        yield usageEvent(req);
        yield { type: 'finish', reason: 'stop' };
        return;
      }

      const isWrite = userText.startsWith('write:');
      const name = isWrite ? 'demo_write' : 'echo';
      const input = isWrite
        ? { path: 'demo.txt', content: userText.slice('write:'.length).trim() }
        : { text: userText };
      const id = `mock-call-${++callCounter}`;
      const json = JSON.stringify(input);

      yield { type: 'tool_call_start', index: 0, id, name };
      const middle = Math.max(1, Math.floor(json.length / 2));
      yield { type: 'tool_call_delta', index: 0, id, json: json.slice(0, middle) };
      if (json.length > middle) {
        yield { type: 'tool_call_delta', index: 0, id, json: json.slice(middle) };
      }
      yield usageEvent(req);
      yield { type: 'finish', reason: 'tool_calls' };
    },
  };

  return {
    id: '@once/plugin-demo-mock-provider',
    setup(ctx) {
      ctx.registerProvider(provider);
    },
  };
}

function textEvents(text: string): ProviderEvent[] {
  const middle = Math.max(1, Math.floor(text.length / 2));
  const events: ProviderEvent[] = [
    { type: 'text', index: 0, delta: text.slice(0, middle) },
    { type: 'text', index: 0, delta: text.slice(middle) },
  ];
  return events.filter((event) => event.type !== 'text' || event.delta.length > 0);
}

function usageEvent(req: ChatRequest): ProviderEvent {
  const inputTokens = Math.max(1, Math.ceil(JSON.stringify(req.messages).length / 4));
  return {
    type: 'usage',
    usage: { inputTokens, outputTokens: 8, totalTokens: inputTokens + 8 },
  };
}

function inspect(messages: readonly Message[]): { userText: string; toolResults: string[] } {
  let lastUser = -1;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === 'user') {
      lastUser = index;
      break;
    }
  }
  const userText = lastUser >= 0 ? textOf(messages[lastUser]) : '';
  const toolResults: string[] = [];
  for (let index = lastUser + 1; index < messages.length; index++) {
    const message = messages[index];
    if (!message) continue;
    for (const block of message.blocks) {
      if (block.type === 'tool_result') toolResults.push(block.content);
    }
  }
  return { userText, toolResults };
}

function textOf(message: Message | undefined): string {
  if (!message) return '';
  return message.blocks
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}
