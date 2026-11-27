import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Tool, ToolResult } from '@once-harness/core';
import { applyEol, detectEol, resolveToolPath } from '@once-harness/platform';
import { describeError } from './fs-utils';

interface WriteArgs {
  path: string;
  content: string;
}

export const writeFileTool: Tool = {
  spec: {
    name: 'write_file',
    description: '创建或覆盖写入文件，并自动创建缺失的父目录。已有文件的换行风格（CRLF/LF）会被保留。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对于工作目录的文件路径' },
        content: { type: 'string', description: '完整文件内容' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  concurrency: 'exclusive',
  risk: 'ask',
  summarize: (input) => `写入文件 ${(input as WriteArgs).path}`,
  async execute(input, context): Promise<ToolResult> {
    const args = input as WriteArgs;
    try {
      const absolute = resolveToolPath(args.path, { cwd: context.cwd });

      // 保留原文件换行风格：否则在 Windows 仓库里改一行会导致整文件 diff。
      let eol: '\n' | '\r\n' = '\n';
      try {
        eol = detectEol(await readFile(absolute, 'utf8'));
      } catch {
        eol = '\n';
      }

      const payload = applyEol(args.content, eol);
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, payload, 'utf8');

      return {
        content: `已写入 ${args.path}（${payload.length} 字符，换行符 ${eol === '\r\n' ? 'CRLF' : 'LF'}）`,
      };
    } catch (error) {
      return { content: `写入文件失败：${describeError(error)}`, isError: true };
    }
  },
};
