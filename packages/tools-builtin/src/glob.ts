import type { Tool, ToolResult } from '@once-harness/core';
import { describeError, globToRegExp, walkFiles } from './fs-utils';

interface GlobArgs {
  pattern: string;
  limit?: number;
}

export const globTool: Tool = {
  spec: {
    name: 'glob',
    description:
      '按 glob 模式查找文件，例如 **/*.ts 或 src/**/test*.js。返回相对于工作目录的路径列表。node_modules、.git 等目录默认忽略。',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'glob 模式，支持 *、**、?' },
        limit: { type: 'number', description: '最多返回多少个结果，默认 200' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
  concurrency: 'parallel',
  risk: 'safe',
  summarize: (input) => `查找文件 ${(input as GlobArgs).pattern}`,
  async execute(input, context): Promise<ToolResult> {
    const args = input as GlobArgs;
    try {
      const matcher = globToRegExp(args.pattern);
      const limit = Math.max(1, Math.floor(args.limit ?? 200));
      const { files, truncated } = await walkFiles({ root: context.cwd });

      const matched = files.filter((file) => matcher.test(file)).slice(0, limit);
      if (matched.length === 0) {
        return { content: `没有找到匹配 ${args.pattern} 的文件` };
      }

      const header = `匹配 ${matched.length} 个文件${truncated ? '（遍历已达上限，结果可能不完整）' : ''}：`;
      return { content: `${header}\n${matched.join('\n')}` };
    } catch (error) {
      return { content: `查找失败：${describeError(error)}`, isError: true };
    }
  },
};
