import { createMessage } from './messages';
import type { ChatRequest } from './provider';
import type { Session } from './session';
import type { Summarizer } from './summarizer';
import type { Message, ToolSpec } from './types';
import { messageTokens, truncate } from './utils';

/** 编辑器侧上下文，由 IDE 界面注入，不进入消息历史。 */
export interface EditorContext {
  activeFile?: string;
  selection?: { startLine: number; endLine: number };
  diagnostics?: string[];
}

export interface ContextOptions {
  model: string;
  /** 基础系统提示词。编辑器上下文会作为独立段落追加在后面。 */
  system: string;
  tools: ToolSpec[];
  compactAt?: number;
  maxOutputTokens?: number;
  /** 超预算时的压缩策略；不提供则退化为直接丢弃旧消息。 */
  summarizer?: Summarizer;
}

export interface CompactionInfo {
  beforeTokens: number;
  afterTokens: number;
  droppedMessages: number;
  /** 是否真的留下了摘要消息（false 表示只是丢弃）。 */
  summarized: boolean;
}

export interface BuildResult {
  request: ChatRequest;
  compaction?: CompactionInfo;
}

/**
 * 构造发给模型的请求。
 *
 * 约束：除摘要器外保持纯函数式——相同输入必须产生相同输出。
 * 摘要器可能调用模型（见 `ModelSummarizer`），因此 `build` 是异步的。
 */
export class ContextManager {
  private readonly options: Required<Pick<ContextOptions, 'compactAt' | 'maxOutputTokens'>> & ContextOptions;

  constructor(options: ContextOptions) {
    this.options = {
      compactAt: 0.7,
      maxOutputTokens: 8192,
      ...options,
    };
  }

  async build(session: Session, editor?: EditorContext, signal?: AbortSignal): Promise<BuildResult> {
    const system = this.composeSystem(editor);
    const budget = Math.floor(session.limits.maxContextTokens * this.options.compactAt);
    const { messages, compaction } = await this.fit(session.messages, budget, signal);

    return {
      request: {
        model: this.options.model,
        system,
        messages,
        tools: this.options.tools,
        maxTokens: this.options.maxOutputTokens,
        ...(signal ? { signal } : {}),
      },
      ...(compaction ? { compaction } : {}),
    };
  }

  /**
   * 编辑器上下文作为独立段落放在系统提示词末尾，而不是插进消息历史。
   * 原因：它会随光标移动高频变化，进入历史会污染会话并在回放时产生噪声。
   */
  private composeSystem(editor?: EditorContext): string {
    const sections: string[] = [this.options.system];
    if (!editor) return sections.join('\n\n');

    const lines: string[] = ['# 当前编辑器上下文'];
    if (editor.activeFile) lines.push(`当前文件: ${editor.activeFile}`);
    if (editor.selection) {
      lines.push(`选中范围: 第 ${editor.selection.startLine} 行至第 ${editor.selection.endLine} 行`);
    }
    if (editor.diagnostics && editor.diagnostics.length > 0) {
      lines.push('诊断信息:');
      for (const item of editor.diagnostics.slice(0, 20)) lines.push(`- ${item}`);
    }
    if (lines.length === 1) return sections.join('\n\n');

    sections.push(lines.join('\n'));
    return sections.join('\n\n');
  }

  /**
   * 预算内收敛历史。
   *
   * 策略：
   * 1. 保留首条 user 消息（原始任务）。
   * 2. 从最新往回保留，直到接近预算。
   * 3. 中间被跳过的消息交给摘要器压成一条消息。
   *
   * 为什么不再「直接丢弃」：长会话里早期消息往往包含用户的约束条件与已确认的结论，
   * 丢弃后模型会重复劳动甚至做出相反的决定。摘要用少量 token 保住骨架。
   */
  private async fit(
    messages: readonly Message[],
    budget: number,
    signal?: AbortSignal,
  ): Promise<{ messages: Message[]; compaction?: CompactionInfo }> {
    const total = messages.reduce((sum, message) => sum + messageTokens(message), 0);
    if (total <= budget) return { messages: [...messages] };

    const head = messages.find((message) => message.role === 'user');
    const rest = messages.filter((message) => message !== head);

    const kept: Message[] = [];
    let used = head ? messageTokens(head) : 0;

    for (let index = rest.length - 1; index >= 0; index -= 1) {
      const message = rest[index];
      if (!message) continue;
      const cost = messageTokens(message);
      if (used + cost > budget && kept.length > 0) break;
      kept.unshift(message);
      used += cost;
    }

    const dropped = rest.slice(0, rest.length - kept.length);

    let summaryMessage: Message | null = null;
    if (dropped.length > 0 && this.options.summarizer) {
      // 摘要自身也占预算，限制在 20% 以内，避免「压缩完还是超预算」。
      const summaryBudgetTokens = Math.floor(budget * 0.2);
      try {
        const raw = await this.options.summarizer.summarize(dropped, signal);
        const clipped = truncate(raw.trim(), summaryBudgetTokens * 3, '\n…（摘要已截断）');
        if (clipped.length > 0) {
          summaryMessage = createMessage('user', [{ type: 'text', text: `[历史摘要]\n${clipped}` }]);
        }
      } catch {
        // 摘要失败不应阻断请求，退化为「丢弃」。
        summaryMessage = null;
      }
    }

    const next: Message[] = [];
    if (head) next.push(head);
    if (summaryMessage) next.push(summaryMessage);
    next.push(...kept);

    const afterTokens = next.reduce((sum, message) => sum + messageTokens(message), 0);

    return {
      messages: next,
      compaction: {
        beforeTokens: total,
        afterTokens,
        droppedMessages: dropped.length,
        summarized: summaryMessage !== null,
      },
    };
  }
}
