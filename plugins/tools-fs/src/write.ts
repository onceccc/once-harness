import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Tool } from '@once/plugin-sdk';
import { preserveEol } from '@once/platform';
import {
  createDiff,
  errorMessage,
  fsPath,
  readTextFile,
  resolveWritablePath,
  stripBom,
  type FsToolsConfig,
} from './fs-utils.js';

interface WriteInput {
  path: string;
  content: string;
}

interface PreparedWrite {
  finalContent: string;
  oldContent: string;
  diff: string;
  existed: boolean;
}

export function createWriteTool(config: FsToolsConfig): Tool {
  return {
    name: 'write_file',
    description: '写入 UTF-8 文本文件；覆盖已有文件时保留原 EOL 与 BOM',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作目录的文件路径' },
        content: { type: 'string', description: '完整文件内容' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    annotations: { readOnly: false, risk: 'medium' },
    async preview(raw, ctx) {
      const input = raw as WriteInput;
      try {
        const abs = await resolveWritablePath(ctx.cwd, input.path);
        const prepared = await prepareWrite(abs, input.path, input.content, config);
        return {
          title: prepared.existed ? `覆盖 ${input.path}` : `创建 ${input.path}`,
          detail: `${Buffer.byteLength(prepared.finalContent, 'utf8')} 字节`,
          ...(prepared.diff ? { diff: prepared.diff } : {}),
        };
      } catch (err) {
        return { title: `写入 ${input.path}`, detail: errorMessage(err) };
      }
    },
    async execute(raw, ctx) {
      const input = raw as WriteInput;
      try {
        const abs = await resolveWritablePath(ctx.cwd, input.path);
        const prepared = await prepareWrite(abs, input.path, input.content, config);
        await mkdir(fsPath(dirname(abs)), { recursive: true });
        await writeFile(fsPath(abs), prepared.finalContent, 'utf8');
        const bytes = Buffer.byteLength(prepared.finalContent, 'utf8');
        return {
          content: `${prepared.existed ? '已覆盖' : '已创建'} ${input.path}（${bytes} 字节）`,
          data: {
            path: input.path,
            bytes,
            created: !prepared.existed,
            eol: prepared.existed ? 'preserved' : 'as-provided',
          },
        };
      } catch (err) {
        return { content: `[write_failed] ${errorMessage(err)}`, isError: true };
      }
    },
  };
}

async function prepareWrite(
  abs: string,
  displayPath: string,
  content: string,
  config: FsToolsConfig,
): Promise<PreparedWrite> {
  const exists = await stat(fsPath(abs))
    .then((info) => info.isFile())
    .catch((err: unknown) => {
      if (isCode(err, 'ENOENT')) return false;
      throw err;
    });

  let finalContent = content;
  let oldContent = '';
  let diff = '';
  if (exists) {
    const existing = await readTextFile(abs, config.maxFileBytes);
    const { text, bom } = stripBom(existing.text);
    oldContent = text;
    finalContent = `${bom ? '\uFEFF' : ''}${preserveEol(text, content)}`;
    diff = createDiff(text, preserveEol(text, content), displayPath);
  } else {
    diff = createDiff('', content, displayPath);
  }

  const bytes = Buffer.byteLength(finalContent, 'utf8');
  if (bytes > config.maxFileBytes) {
    throw new Error(`内容过大（${bytes} 字节，上限 ${config.maxFileBytes}）`);
  }
  return { finalContent, oldContent, diff, existed: exists };
}

function isCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}
