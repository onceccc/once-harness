import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Tool, ToolResult } from '@once-harness/core';
import { toLf } from '@once-harness/platform';
import { describeError, globToRegExp, walkFiles } from './fs-utils';

interface GrepArgs {
  pattern: string;
  glob?: string;
  max_results?: number;
}

const MAX_FILE_BYTES = 1024 * 1024;

export const grepTool: Tool = {
  spec: {
    name: 'grep',
    description:
      '在文件内容中搜索正则表达式，返回匹配的文件路径、行号与行内容。可用 glob 参数限制搜索范围，例如 **/*.ts。',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'JavaScript 正则表达式（不支持后行断言等高级语法以外的特性）' },
        glob: { type: 'string', description: '可选的路径过滤模式，例如 **/*.ts' },
        max_results: { type: 'number', description: '最多返回多少条匹配，默认 100' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
  concurrency: 'parallel',
  risk: 'safe',
  summarize: (input) => `搜索内容 ${(input as GrepArgs).pattern}`,
  async execute(input, context): Promise<ToolResult> {
    const args = input as GrepArgs;

    let matcher: RegExp;
    try {
      matcher = new RegExp(args.pattern);
    } catch (error) {
      return { content: `正则表达式无效：${describeError(error)}`, isError: true };
    }

    try {
      const fileFilter = args.glob ? globToRegExp(args.glob) : null;
      const maxResults = Math.max(1, Math.floor(args.max_results ?? 100));
      const { files } = await walkFiles({ root: context.cwd });

      const hits: string[] = [];
      for (const file of files) {
        if (fileFilter && !fileFilter.test(file)) continue;
        if (hits.length >= maxResults) break;

        let content: string;
        try {
          content = await readFile(join(context.cwd, file), 'utf8');
        } catch {
          continue;
        }
        if (content.length > MAX_FILE_BYTES) continue;

        const lines = toLf(content).split('\n');
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index] ?? '';
          if (!matcher.test(line)) continue;
          hits.push(`${file}:${index + 1}: ${line.trim()}`);
          if (hits.length >= maxResults) break;
        }
      }

      if (hits.length === 0) {
        return { content: `没有匹配 ${args.pattern} 的内容` };
      }
      const truncated = hits.length >= maxResults ? `\n…（已达上限 ${maxResults} 条，可缩小范围）` : '';
      return { content: hits.join('\n') + truncated };
    } catch (error) {
      return { content: `搜索失败：${describeError(error)}`, isError: true };
    }
  },
};
