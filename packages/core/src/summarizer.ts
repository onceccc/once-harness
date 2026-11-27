import type { Message } from './types';
import { isTextBlock, isToolUseBlock } from './types';
import { truncate } from './utils';

/**
 * 上下文摘要器。
 *
 * 抽象成接口而非写死实现，是因为「如何压缩历史」是策略问题：
 * 本地提取式实现零成本但有损；模型摘要保真度高但多一次调用与延迟。
 * 内核只负责在超预算时调用它，不关心具体做法。
 */
export interface Summarizer {
  summarize(messages: readonly Message[], signal?: AbortSignal): Promise<string>;
}

/**
 * 提取式摘要（默认实现）。
 *
 * 不调用模型：把每条消息压缩成一行，保留角色、文本开头与调用的工具名。
 * 目的不是「理解」历史，而是保留「做过什么」的骨架，让模型知道进度，
 * 同时把 token 占用降低一到两个数量级。
 *
 * 局限：会丢失具体参数与错误细节。对需要精确回溯的场景，
 * 应改用 `ModelSummarizer`。
 */
export class ExtractiveSummarizer implements Summarizer {
  constructor(private readonly perMessageChars = 120) {}

  async summarize(messages: readonly Message[]): Promise<string> {
    const lines: string[] = [];

    for (const message of messages) {
      const text = message.blocks
        .filter(isTextBlock)
        .map((block) => block.text.replace(/\s+/g, ' ').trim())
        .filter((value) => value.length > 0)
        .join(' ');

      // 工具结果通常很长且细节对后续决策价值低，只留极短开头 + 标记。
      // 若按普通消息的 120 字符保留，摘要本身就会失去压缩效果。
      if (message.role === 'tool') {
        const preview = text.length > 0 ? truncate(text, 60, '…') : '';
        lines.push(`- 工具: ${preview}${preview ? ' ' : ''}[工具结果]`);
        continue;
      }

      const tools = message.blocks.filter(isToolUseBlock).map((block) => block.name);

      const parts: string[] = [];
      if (text.length > 0) parts.push(truncate(text, this.perMessageChars, '…'));
      if (tools.length > 0) parts.push(`[调用 ${tools.join(', ')}]`);

      if (parts.length === 0) continue;
      lines.push(`- ${labelOf(message)}: ${parts.join(' ')}`);
    }

    return lines.length > 0 ? lines.join('\n') : '';
  }
}

function labelOf(message: Message): string {
  switch (message.role) {
    case 'user':
      return '用户';
    case 'assistant':
      return '助手';
    case 'tool':
      return '工具';
    case 'system':
      return '系统';
  }
}
