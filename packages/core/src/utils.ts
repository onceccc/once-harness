import type { Message } from './types';

let counter = 0;

/** 生成可读且单调递增的标识，便于日志中肉眼排序。 */
export function newId(prefix: string): string {
  counter += 1;
  const stamp = Date.now().toString(36);
  const seq = counter.toString(36).padStart(3, '0');
  return `${prefix}_${stamp}${seq}`;
}

/**
 * 粗略 token 估算。
 *
 * 内核不引入 tokenizer：跨厂商分词器各不相同，精确值由 Provider 返回的 usage 提供。
 * 这里只用于「预算水位线」判断，误差可接受。
 * 中文按约 1.5 字符/token，英文按约 4 字符/token，取折中系数 3。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3);
}

export function messageTokens(message: Message): number {
  let total = 0;
  for (const block of message.blocks) {
    switch (block.type) {
      case 'text':
      case 'reasoning':
        total += estimateTokens(block.text);
        break;
      case 'tool_use':
        total += estimateTokens(block.name) + estimateTokens(JSON.stringify(block.input ?? {}));
        break;
      case 'tool_result':
        total += estimateTokens(block.content);
        break;
    }
    total += 4; // 消息与块的结构开销
  }
  return total;
}

export function truncate(text: string, maxChars: number, note = '\n…（已截断）'): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + note;
}
