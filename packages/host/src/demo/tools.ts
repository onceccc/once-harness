/** M0 演示工具：echo（只读）与 demo_write（需要审批，不落盘）。 */

import type { Plugin, Tool } from '@once/kernel';

const echo: Tool = {
  name: 'echo',
  description: '回显一段文本',
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '要回显的文本' },
    },
    required: ['text'],
    additionalProperties: false,
  },
  annotations: { readOnly: true, risk: 'low' },
  async execute(input) {
    const { text } = input as { text: string };
    return { content: text };
  },
};

const demoWrite: Tool = {
  name: 'demo_write',
  description: '演示用写入工具；只模拟写入，不触碰文件系统',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '目标路径（仅用于展示）' },
      content: { type: 'string', description: '要写入的内容' },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
  annotations: { readOnly: false, risk: 'medium' },
  async execute(input) {
    const { path, content } = input as { path: string; content: string };
    return { content: `已模拟写入 ${path}：${content}（演示工具不落盘）` };
  },
  async preview(input) {
    const { path, content } = input as { path: string; content: string };
    return {
      title: `修改 ${path}`,
      detail: `写入 ${content.length} 字符`,
      diff: `--- a/${path}\n+++ b/${path}\n@@ -0,0 +1 @@\n+${content}`,
    };
  },
};

export function createDemoToolsPlugin(): Plugin {
  return {
    id: '@once/plugin-demo-tools',
    setup(ctx) {
      ctx.registerTool(echo);
      ctx.registerTool(demoWrite);
    },
  };
}
