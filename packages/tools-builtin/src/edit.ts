import { readFile, writeFile } from 'node:fs/promises';
import type { Tool, ToolResult } from '@once-harness/core';
import { applyEol, detectEol, resolveToolPath, toLf } from '@once-harness/platform';
import { countOccurrences, describeError } from './fs-utils';

interface EditArgs {
  path: string;
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

export const editFileTool: Tool = {
  spec: {
    name: 'edit_file',
    description:
      '对文件做精确字符串替换。old_string 必须在文件中唯一出现，否则请提供更长的上下文，或显式启用 replace_all。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对于工作目录的文件路径' },
        old_string: { type: 'string', description: '待替换的原文，需与文件内容逐字符一致' },
        new_string: { type: 'string', description: '替换后的内容' },
        replace_all: { type: 'boolean', description: '是否替换全部匹配项，默认 false' },
      },
      required: ['path', 'old_string', 'new_string'],
      additionalProperties: false,
    },
  },
  concurrency: 'exclusive',
  risk: 'ask',
  summarize: (input) => `编辑文件 ${(input as EditArgs).path}`,
  async execute(input, context): Promise<ToolResult> {
    const args = input as EditArgs;
    try {
      const absolute = resolveToolPath(args.path, { cwd: context.cwd });
      const raw = await readFile(absolute, 'utf8');
      const eol = detectEol(raw);

      // 统一到 LF 再匹配：模型给出的 old_string 通常使用 LF，
      // 直接在 CRLF 文件里匹配会永远失败。
      const text = toLf(raw);
      const target = toLf(args.old_string);
      const replacement = toLf(args.new_string);

      if (target.length === 0) {
        return { content: 'old_string 不能为空', isError: true };
      }

      const count = countOccurrences(text, target);
      if (count === 0) {
        return {
          content: '未找到 old_string，请确认它是否与文件内容逐字符一致（注意缩进与空白）。',
          isError: true,
        };
      }
      if (count > 1 && args.replace_all !== true) {
        return {
          content: `old_string 在文件中出现 ${count} 次，无法确定替换位置。请提供更长的上下文，或设置 replace_all 为 true。`,
          isError: true,
        };
      }

      const next = args.replace_all === true
        ? text.split(target).join(replacement)
        : text.replace(target, replacement);

      await writeFile(absolute, applyEol(next, eol), 'utf8');
      return { content: `已替换 ${args.replace_all === true ? count : 1} 处，文件 ${args.path}` };
    } catch (error) {
      return { content: `编辑文件失败：${describeError(error)}`, isError: true };
    }
  },
};
