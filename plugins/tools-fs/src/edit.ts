import { writeFile } from 'node:fs/promises';
import type { Tool } from '@once/plugin-sdk';
import { detectEol, normalizeToEol } from '@once/platform';
import {
  createDiff,
  errorMessage,
  fsPath,
  readTextFile,
  resolveWritablePath,
  stripBom,
  type FsToolsConfig,
} from './fs-utils.js';

interface EditInput {
  path: string;
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

interface PreparedEdit {
  finalContent: string;
  oldContent: string;
  newContent: string;
  diff: string;
  replaced: number;
}

export function createEditTool(config: FsToolsConfig): Tool {
  return {
    name: 'edit_file',
    description: '在文件中替换精确字符串；默认只允许唯一匹配，可显式 replace_all',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作目录的文件路径' },
        old_string: { type: 'string', description: '要替换的原文（非空）' },
        new_string: { type: 'string', description: '替换后的内容' },
        replace_all: { type: 'boolean', description: '替换所有匹配' },
      },
      required: ['path', 'old_string', 'new_string'],
      additionalProperties: false,
    },
    annotations: { readOnly: false, risk: 'medium' },
    async preview(raw, ctx) {
      const input = raw as EditInput;
      try {
        const abs = await resolveWritablePath(ctx.cwd, input.path);
        const prepared = await prepareEdit(abs, input, config);
        return {
          title: `编辑 ${input.path}`,
          detail: `替换 ${prepared.replaced} 处`,
          ...(prepared.diff ? { diff: prepared.diff } : {}),
        };
      } catch (err) {
        return { title: `编辑 ${input.path}`, detail: errorMessage(err) };
      }
    },
    async execute(raw, ctx) {
      const input = raw as EditInput;
      try {
        const abs = await resolveWritablePath(ctx.cwd, input.path);
        const prepared = await prepareEdit(abs, input, config);
        await writeFile(fsPath(abs), prepared.finalContent, 'utf8');
        return {
          content: `已编辑 ${input.path}（替换 ${prepared.replaced} 处）`,
          data: { path: input.path, replaced: prepared.replaced },
        };
      } catch (err) {
        return { content: `[edit_failed] ${errorMessage(err)}`, isError: true };
      }
    },
  };
}

async function prepareEdit(
  abs: string,
  input: EditInput,
  config: FsToolsConfig,
): Promise<PreparedEdit> {
  if (input.old_string === '') throw new Error('old_string 不能为空');
  const existing = await readTextFile(abs, config.maxFileBytes);
  const { text, bom } = stripBom(existing.text);
  const eol = detectEol(text);
  const haystack = normalizeToEol(text, '\n');
  const needle = normalizeToEol(input.old_string, '\n');
  const replacement = normalizeToEol(input.new_string, '\n');

  const count = countOccurrences(haystack, needle);
  if (count === 0) throw new Error('未找到 old_string');
  if (count > 1 && input.replace_all !== true) {
    throw new Error(`匹配到 ${count} 处，请提供更多上下文或设置 replace_all`);
  }

  const replacedText =
    input.replace_all === true
      ? haystack.split(needle).join(replacement)
      : replaceFirst(haystack, needle, replacement);
  const newBody = normalizeToEol(replacedText, eol);
  const finalContent = `${bom ? '\uFEFF' : ''}${newBody}`;
  if (Buffer.byteLength(finalContent, 'utf8') > config.maxFileBytes) {
    throw new Error(`编辑后文件过大（上限 ${config.maxFileBytes} 字节）`);
  }
  return {
    finalContent,
    oldContent: text,
    newContent: replacedText,
    diff: createDiff(text, replacedText, input.path),
    replaced: input.replace_all === true ? count : 1,
  };
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = 0;
  for (;;) {
    const found = haystack.indexOf(needle, index);
    if (found < 0) return count;
    count++;
    index = found + needle.length;
  }
}

function replaceFirst(haystack: string, needle: string, replacement: string): string {
  const index = haystack.indexOf(needle);
  return `${haystack.slice(0, index)}${replacement}${haystack.slice(index + needle.length)}`;
}
