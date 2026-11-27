import { readFile } from 'node:fs/promises';
import type { Tool, ToolResult } from '@once-harness/core';
import { resolveToolPath, toLf } from '@once-harness/platform';
import { describeError } from './fs-utils';

interface ReadArgs {
  path: string;
  offset?: number;
  limit?: number;
}

export const readFileTool: Tool = {
  spec: {
    name: 'read_file',
    description: '读取文本文件，返回带行号的内容。文件较大时使用 offset / limit 分段读取，避免一次读入过多内容。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对于工作目录的文件路径' },
        offset: { type: 'number', description: '起始行号，从 1 开始，默认 1' },
        limit: { type: 'number', description: '最多读取的行数，默认 200' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  concurrency: 'parallel',
  risk: 'safe',
  summarize: (input) => `读取文件 ${(input as ReadArgs).path}`,
  async execute(input, context): Promise<ToolResult> {
    const args = input as ReadArgs;
    try {
      const absolute = resolveToolPath(args.path, { cwd: context.cwd });
      const raw = await readFile(absolute, 'utf8');
      const lines = toLf(raw).split('\n');

      const offset = Math.max(1, Math.floor(args.offset ?? 1));
      const limit = Math.max(1, Math.floor(args.limit ?? 200));
      const slice = lines.slice(offset - 1, offset - 1 + limit);

      if (slice.length === 0) {
        return { content: `（第 ${offset} 行之后没有内容，文件共 ${lines.length} 行）` };
      }

      const body = slice
        .map((line, index) => `${String(offset + index).padStart(6)}| ${line}`)
        .join('\n');

      const reachedEnd = offset - 1 + slice.length >= lines.length;
      const note = reachedEnd
        ? ''
        : `\n…（文件共 ${lines.length} 行，已显示至第 ${offset - 1 + slice.length} 行，可继续用 offset 读取）`;

      return { content: body + note };
    } catch (error) {
      return { content: `读取文件失败：${describeError(error)}`, isError: true };
    }
  },
};
