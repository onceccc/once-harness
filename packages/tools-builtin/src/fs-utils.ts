import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { toPosixPath } from '@once-harness/platform';

/** 默认忽略的目录，避免遍历 node_modules 拖垮性能。 */
export const DEFAULT_IGNORES = ['node_modules', '.git', 'dist', 'build', '.once-harness'];

export interface WalkOptions {
  root: string;
  ignores?: readonly string[];
  maxFiles?: number;
}

export interface WalkResult {
  files: string[];
  truncated: boolean;
}

/** 递归列出文件（返回相对 root 的正斜杠路径）。 */
export async function walkFiles(options: WalkOptions): Promise<WalkResult> {
  const ignores = new Set(options.ignores ?? DEFAULT_IGNORES);
  const maxFiles = options.maxFiles ?? 5000;
  const files: string[] = [];
  let truncated = false;

  async function visit(directory: string): Promise<void> {
    if (truncated) return;
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (truncated) return;
      if (entry.isDirectory()) {
        if (ignores.has(entry.name)) continue;
        await visit(join(directory, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      files.push(toPosixPath(relative(options.root, join(directory, entry.name))));
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
    }
  }

  await visit(options.root);
  return { files, truncated };
}

/**
 * 将简化的 glob 模式转为正则。
 *
 * 支持 `*`（单层）、`**`（跨层）、`?`（单字符）。
 * 刻意不实现完整 glob 语法：模型实际使用中以 `** /*.ts` 这类简单模式为主，
 * 引入第三方库不划算。若后续确有复杂需求，应替换此处而非在各工具里打补丁。
 */
export function globToRegExp(pattern: string): RegExp {
  let out = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1;
        if (pattern[index + 1] === '/') {
          index += 1;
          out += '(?:.*/)?';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      out += '[^/]';
      continue;
    }
    if (char !== undefined && '\\^$+.()|{}[]'.includes(char)) {
      out += `\\${char}`;
      continue;
    }
    out += char ?? '';
  }
  return new RegExp(`${out}$`);
}

/** 把底层错误转成模型能理解的一句话，避免把堆栈直接回灌。 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    if ('code' in error && error.code === 'ENOENT') return '文件或目录不存在';
    if ('code' in error && error.code === 'EACCES') return '没有访问权限';
    return error.message;
  }
  return String(error);
}

export function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}
