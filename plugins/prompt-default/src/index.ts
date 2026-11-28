/** 默认提示词：基础系统段 + 工作目录 + 平台 + 工具使用约束。 */

import { currentPlatform, type AnyPlatform } from '@once/platform';
import { definePlugin, type Plugin } from '@once/plugin-sdk';

const BASE_INSTRUCTIONS =
  '你是 once-harness 的编码助手。只能通过提供的工具读取、修改文件或执行命令，不要臆造工具名。' +
  '修改前先确认相关文件内容；写操作要说明意图；完成后用中文简要总结结果与验证方式。';

export interface PromptOptions {
  instructions?: string;
}

export function createPromptPlugin(options: PromptOptions = {}): Plugin {
  return {
    id: '@once/plugin-prompt-default',
    setup(ctx) {
      const configured = ctx.config['instructions'];
      const extra =
        typeof configured === 'string' && configured.trim() !== ''
          ? configured.trim()
          : options.instructions;
      ctx.on('context.build', ({ draft }) => {
        draft.system.unshift(
          { id: 'prompt.default', text: extra ? `${BASE_INSTRUCTIONS}\n${extra}` : BASE_INSTRUCTIONS },
          { id: 'prompt.cwd', text: `工作目录：${draft.cwd ?? '(未知)'}` },
          { id: 'prompt.platform', text: `平台：${platformLabel(currentPlatform())}` },
        );
      });
    },
  };
}

export default createPromptPlugin();

function platformLabel(platform: AnyPlatform): string {
  if (platform === 'darwin') return 'macOS';
  if (platform === 'win32') return 'Windows';
  return platform;
}
