import type { ChatRequest, Provider, StreamEvent } from '@once-harness/core';
import { newId } from '@once-harness/core';

export type MockAction =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; input: unknown }
  | { kind: 'end'; text?: string };

export interface MockProviderOptions {
  /** 每次 stream 调用消费一组动作，按顺序推进。 */
  steps: MockAction[][];
  model?: string;
  /** 每个流分片之间的延迟，用于观察流式渲染。测试中可设为 0。 */
  chunkDelayMs?: number;
}

/**
 * 脚本化 Mock Provider。
 *
 * 存在意义：让内核闭环可以在无网络、无 API 凭据的环境下被完整验证。
 * 它按「调用次数」推进脚本，因此同一轮内的多次模型往返会被正确消费；
 * 若需要重放复杂交互，应构造与消息序列对应的脚本，而不是依赖随机性。
 */
export class MockProvider implements Provider {
  readonly id = 'mock';

  private cursor = 0;
  private readonly steps: MockAction[][];
  private readonly chunkDelayMs: number;

  constructor(options: MockProviderOptions) {
    this.steps = options.steps;
    this.chunkDelayMs = options.chunkDelayMs ?? 0;
  }

  reset(): void {
    this.cursor = 0;
  }

  async *stream(_request: ChatRequest): AsyncIterable<StreamEvent> {
    const step = this.steps[this.cursor] ?? [{ kind: 'end' as const }];
    this.cursor += 1;

    let toolIndex = 0;
    for (const action of step) {
      if (action.kind === 'text') {
        for (const chunk of chunkText(action.text, 24)) {
          yield { type: 'text_delta', text: chunk };
          await this.delay();
        }
        continue;
      }

      if (action.kind === 'tool') {
        toolIndex += 1;
        const id = newId(`call${toolIndex}`);
        yield { type: 'tool_use_start', id, name: action.name };
        const json = JSON.stringify(action.input ?? {});
        for (const chunk of chunkText(json, 16)) {
          yield { type: 'tool_use_delta', id, json: chunk };
          await this.delay();
        }
        continue;
      }

      if (action.text) {
        yield { type: 'text_delta', text: action.text };
      }
    }

    const hasTool = step.some((action) => action.kind === 'tool');
    yield { type: 'usage', inputTokens: 800, outputTokens: 160 };
    yield { type: 'done', stopReason: hasTool ? 'tool_use' : 'end_turn' };
  }

  private async delay(): Promise<void> {
    if (this.chunkDelayMs <= 0) return;
    await new Promise((resolve) => setTimeout(resolve, this.chunkDelayMs));
  }
}

function chunkText(text: string, size: number): string[] {
  if (text.length === 0) return [];
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += size) {
    chunks.push(text.slice(index, index + size));
  }
  return chunks;
}
