/** M0 演示提示词插件：只追加系统段，不进入 durable 消息历史。 */

import type { Plugin } from '@once/kernel';

export function createDemoPromptPlugin(): Plugin {
  return {
    id: '@once/plugin-demo-prompt',
    setup(ctx) {
      ctx.on('context.build', ({ draft }) => {
        draft.system.unshift({
          id: 'demo.system',
          text: '你是 once-harness 的演示代理。需要时调用工具，完成后用中文简要总结。',
        });
      });
    },
  };
}
