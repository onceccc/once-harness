/** 事件渲染器：只消费事件，不参与业务判定。 */

import type { ContentBlock, HarnessEvent } from '@once/host';

export interface Renderer {
  onEvent(event: HarnessEvent): void;
}

export interface RendererOptions {
  stdout?: NodeJS.WritableStream;
  maxToolPreview?: number;
}

export function createRenderer(options: RendererOptions = {}): Renderer {
  const out = options.stdout ?? process.stdout;
  const maxToolPreview = options.maxToolPreview ?? 400;
  let lineOpen = false;
  let deltaSinceCommit = false;

  const newline = (): void => {
    if (lineOpen) {
      out.write('\n');
      lineOpen = false;
    }
  };

  return {
    onEvent(event) {
      switch (event.type) {
        case 'turn.started':
          deltaSinceCommit = false;
          break;
        case 'text.delta':
          out.write(event.delta);
          lineOpen = !event.delta.endsWith('\n');
          deltaSinceCommit = true;
          break;
        case 'reasoning.delta':
          break;
        case 'tool_call.start':
          newline();
          out.write(`⚙ ${event.name}\n`);
          deltaSinceCommit = false;
          break;
        case 'tool.completed': {
          newline();
          const mark = event.isError ? '✗' : '✓';
          out.write(`  ${mark} ${event.name}: ${oneLine(event.content, maxToolPreview)}\n`);
          break;
        }
        case 'message.committed': {
          if (!deltaSinceCommit) {
            const text = textOf(event.message.blocks);
            if (text) out.write(text);
          }
          newline();
          deltaSinceCommit = false;
          break;
        }
        case 'turn.finished':
          newline();
          if (event.error) {
            out.write(`! ${event.error}\n`);
          } else if (event.reason === 'aborted') {
            out.write('（已取消）\n');
          } else if (event.reason === 'max_steps') {
            out.write('（达到步数上限）\n');
          }
          break;
        default:
          break;
      }
    },
  };
}

function textOf(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s*\n\s*/g, ' ↵ ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max)}…`;
}
