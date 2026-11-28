import type { Tool } from '@once/plugin-sdk';
import {
  errorMessage,
  readTextFile,
  resolveReadablePath,
  sliceLines,
  stripBom,
  type FsToolsConfig,
} from './fs-utils.js';

export function createReadTool(config: FsToolsConfig): Tool {
  return {
    name: 'read_file',
    description: '读取 UTF-8 文本文件；可用 offset/limit 按行读取大文件',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作目录的文件路径' },
        offset: { type: 'integer', description: '起始行（1 起）' },
        limit: { type: 'integer', description: '最多读取行数' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    annotations: { readOnly: true, risk: 'low' },
    async execute(raw, ctx) {
      const input = raw as { path: string; offset?: number; limit?: number };
      try {
        const abs = await resolveReadablePath(ctx.cwd, input.path);
        const { text, bytes } = await readTextFile(abs, config.maxFileBytes);
        const content = stripBom(text).text;
        const offset = input.offset ?? 1;
        const limit = Math.min(Math.max(input.limit ?? 2000, 1), 10_000);
        const slice = sliceLines(content, offset, limit);
        let output = slice.text;
        if (slice.truncated) {
          output += `\n\n[... 文件共 ${slice.totalLines} 行，已显示 ${slice.start}-${slice.end} 行]`;
        } else if (input.offset === undefined && input.limit === undefined) {
          output = content;
        }
        return {
          content: output,
          data: {
            path: input.path,
            bytes,
            totalLines: slice.totalLines,
            start: slice.start,
            end: slice.end,
          },
        };
      } catch (err) {
        return { content: `[read_failed] ${errorMessage(err)}`, isError: true };
      }
    },
  };
}
