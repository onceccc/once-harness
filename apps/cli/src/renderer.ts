import type { HarnessEvent } from '@once-harness/core';

const INDENT = '  ';

function indentBlock(text: string, maxLines = 20): string {
  const lines = text.split('\n');
  const shown = lines.slice(0, maxLines);
  const body = shown.map((line) => `${INDENT}${line}`).join('\n');
  if (lines.length <= maxLines) return body;
  return `${body}\n${INDENT}…（其余 ${lines.length - maxLines} 行已省略）`;
}

/**
 * 终端事件渲染器。
 *
 * 只读事件、不改状态：这与未来 IDE 渲染器消费的是同一份事件流，
 * 因此这里出现的任何信息都应当对 IDE 同样可见。
 */
export function renderEvent(event: HarnessEvent): void {
  switch (event.type) {
    case 'turn.started':
      console.log(`\n[turn] 开始 ${event.turnId}（agent=${event.agentId}）`);
      break;

    case 'assistant.delta':
      process.stdout.write(event.text);
      break;

    case 'assistant.reasoning':
      // 推理内容默认折叠，避免刷屏；需要时可通过日志回看。
      break;

    case 'tool.requested':
      console.log(`\n[tool] -> ${event.call.name} ${compact(event.call.input)}`);
      break;

    case 'tool.decided':
      if (event.decision.kind === 'deny') {
        console.log(`[tool] 拒绝：${event.decision.reason}`);
      } else if (event.decision.kind === 'ask') {
        console.log(`[tool] 待确认：${event.decision.request.summary}`);
      }
      break;

    case 'tool.completed':
      console.log(`[tool] <- ${event.toolName} ${event.result.isError ? '失败' : '成功'}（${event.durationMs}ms）`);
      console.log(indentBlock(event.result.content));
      break;

    case 'context.compacted':
      console.log(
        `\n[context] 压缩：${event.beforeTokens} -> ${event.afterTokens} tokens，丢弃 ${event.droppedMessages} 条消息`,
      );
      break;

    case 'turn.finished':
      console.log(
        `\n[turn] 结束 stop=${event.stopReason} tokens(in/out)=${event.usage.inputTokens}/${event.usage.outputTokens}`,
      );
      break;

    case 'turn.failed':
      console.log(`\n[turn] 失败：${event.error}`);
      break;
  }
}

function compact(input: unknown): string {
  const text = JSON.stringify(input ?? {});
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}
