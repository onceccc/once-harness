/** 文件工具共享能力：路径安全、读取上限、遍历、glob、diff。 */

import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PathEscapeError, decodeUtf8, resolveWithin, toLongPath } from '@once/platform';

export interface FsToolsConfig {
  maxFileBytes: number;
  maxSearchResults: number;
  maxGrepFileBytes: number;
  maxScannedFiles: number;
}

export const DEFAULT_FS_CONFIG: FsToolsConfig = {
  maxFileBytes: 1_000_000,
  maxSearchResults: 200,
  maxGrepFileBytes: 1_000_000,
  maxScannedFiles: 5_000,
};

const SKIP_DIRS = new Set(['.git', 'node_modules', '.once']);

export function readFsConfig(raw: Readonly<Record<string, unknown>>): FsToolsConfig {
  return {
    maxFileBytes: positive(raw['maxFileBytes'], DEFAULT_FS_CONFIG.maxFileBytes),
    maxSearchResults: positive(raw['maxSearchResults'], DEFAULT_FS_CONFIG.maxSearchResults),
    maxGrepFileBytes: positive(raw['maxGrepFileBytes'], DEFAULT_FS_CONFIG.maxGrepFileBytes),
    maxScannedFiles: positive(raw['maxScannedFiles'], DEFAULT_FS_CONFIG.maxScannedFiles),
  };
}

/** 读取路径：词法防护 + realpath 防护（拒绝符号链接逃逸）。 */
export async function resolveReadablePath(cwd: string, input: string): Promise<string> {
  const lexical = resolveWithin(cwd, input);
  const realCwd = await realCwdOrThrow(cwd);
  let realTarget: string;
  try {
    realTarget = await realpath(fsPath(lexical));
  } catch (err) {
    throw new Error(`路径不可访问: ${input}（${errorMessage(err)}）`);
  }
  assertInside(realCwd, realTarget, input);
  return lexical;
}

/** 写入路径：存在则校验真实目标；不存在则校验最近的已存在祖先目录。 */
export async function resolveWritablePath(cwd: string, input: string): Promise<string> {
  const lexical = resolveWithin(cwd, input);
  const realCwd = await realCwdOrThrow(cwd);
  const existing = await realpath(fsPath(lexical)).catch((err: unknown) => {
    if (isCode(err, 'ENOENT')) return undefined;
    throw err;
  });
  if (existing) {
    assertInside(realCwd, existing, input);
    return lexical;
  }
  let ancestor = dirname(lexical);
  for (;;) {
    const realAncestor = await realpath(fsPath(ancestor)).catch((err: unknown) => {
      if (isCode(err, 'ENOENT')) return undefined;
      throw err;
    });
    if (realAncestor) {
      assertInside(realCwd, realAncestor, input);
      return lexical;
    }
    const parent = dirname(ancestor);
    if (parent === ancestor) throw new Error(`无法解析父目录: ${input}`);
    ancestor = parent;
  }
}

export interface ReadTextResult {
  text: string;
  bytes: number;
}

export async function readTextFile(abs: string, maxBytes: number): Promise<ReadTextResult> {
  const info = await stat(fsPath(abs));
  if (!info.isFile()) throw new Error(`不是普通文件: ${abs}`);
  if (info.size > maxBytes) {
    throw new Error(`文件过大（${info.size} 字节，上限 ${maxBytes}）`);
  }
  const buffer = await readFile(fsPath(abs));
  if (isUtf16(buffer)) throw new Error('UTF-16 文件不支持，请先转换为 UTF-8');
  if (isProbablyBinary(buffer)) throw new Error('二进制文件不支持');
  try {
    return { text: decodeUtf8(buffer), bytes: info.size };
  } catch (err) {
    throw new Error(`文件不是合法 UTF-8: ${errorMessage(err)}`);
  }
}

/** Windows 长路径统一加 \\?\ 前缀；其它平台原样返回。 */
export function fsPath(abs: string): string {
  return toLongPath(abs);
}

/** UTF-16（LE/BE）带 BOM 的文件不能按 UTF-8 读，给出明确错误。 */
export function isUtf16(buffer: Uint8Array): boolean {
  return (
    buffer.length >= 2 &&
    ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff))
  );
}

export function isProbablyBinary(buffer: Uint8Array): boolean {
  const limit = Math.min(buffer.length, 8192);
  for (let index = 0; index < limit; index++) {
    if (buffer[index] === 0) return true;
  }
  return false;
}

export interface WalkStats {
  /** 访问过的目录项（文件 + 目录）数量。 */
  scanned: number;
  /** 达到上限后提前结束。 */
  capped: boolean;
}

export async function* walkFiles(
  root: string,
  options: { maxScanned?: number; stats?: WalkStats } = {},
): AsyncGenerator<string> {
  const maxScanned = options.maxScanned ?? Number.POSITIVE_INFINITY;
  const stats = options.stats ?? { scanned: 0, capped: false };
  const stack: string[] = [''];
  while (stack.length > 0) {
    const relDir = stack.pop() ?? '';
    const absDir = relDir ? join(root, relDir) : root;
    let entries;
    try {
      entries = await readdir(fsPath(absDir), { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      stats.scanned += 1;
      if (stats.scanned > maxScanned) {
        stats.capped = true;
        return;
      }
      if (entry.isSymbolicLink()) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(rel);
      } else if (entry.isFile()) {
        yield rel;
      }
    }
  }
}

/** 无斜杠的模式按“任意深度文件名”匹配；支持 ** * ? [abc]。 */
export function globToRegExp(pattern: string): RegExp {
  let normalized = pattern.replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) {
    throw new Error('glob 模式必须是相对路径');
  }
  if (normalized.split('/').includes('..')) throw new Error('glob 模式不能包含 ..');
  if (!normalized.includes('/')) normalized = `**/${normalized}`;

  let source = '^';
  for (let index = 0; index < normalized.length; index++) {
    const char = normalized[index];
    if (char === '*') {
      if (normalized[index + 1] === '*') {
        index++;
        if (normalized[index + 1] === '/') {
          index++;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[') {
      const end = normalized.indexOf(']', index + 1);
      if (end > index + 1) {
        source += normalized.slice(index, end + 1);
        index = end;
      } else {
        source += '\\[';
      }
    } else {
      source += escapeRegExp(char ?? '');
    }
  }
  return new RegExp(`${source}$`);
}

export interface LineSlice {
  text: string;
  totalLines: number;
  start: number;
  end: number;
  truncated: boolean;
}

export function sliceLines(text: string, offset = 1, limit = 2000): LineSlice {
  const lines = text === '' ? [] : text.split(/\r\n|\r|\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const totalLines = lines.length;
  const start = Math.max(1, Math.floor(offset));
  const safeLimit = Math.max(1, Math.floor(limit));
  const end = Math.min(totalLines, start + safeLimit - 1);
  return {
    text: lines.slice(start - 1, end).join('\n'),
    totalLines,
    start,
    end,
    truncated: start > 1 || end < totalLines,
  };
}

export function stripBom(text: string): { text: string; bom: boolean } {
  return text.startsWith('\uFEFF') ? { text: text.slice(1), bom: true } : { text, bom: false };
}

export function createDiff(
  oldText: string,
  newText: string,
  displayPath: string,
  maxLines = 120,
): string {
  if (oldText === newText) return '';
  const oldLines = oldText === '' ? [] : oldText.split(/\r\n|\r|\n/);
  const newLines = newText === '' ? [] : newText.split(/\r\n|\r|\n/);
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  const oldMiddle = oldLines.slice(prefix, oldLines.length - suffix);
  const newMiddle = newLines.slice(prefix, newLines.length - suffix);

  const output: string[] = [
    `--- a/${displayPath}`,
    `+++ b/${displayPath}`,
    `@@ -${prefix + 1},${oldMiddle.length} +${prefix + 1},${newMiddle.length} @@`,
  ];
  let truncated = false;
  const push = (line: string): void => {
    if (output.length >= maxLines) {
      truncated = true;
      return;
    }
    output.push(line);
  };
  for (const line of oldMiddle) push(`-${line}`);
  for (const line of newMiddle) push(`+${line}`);
  if (truncated) output.push('...（diff 已截断）');
  return output.join('\n');
}

export function displayPath(baseInput: string, rel: string): string {
  const normalized = baseInput.replaceAll('\\', '/').replace(/\/+$/, '');
  return normalized === '' || normalized === '.' ? rel : `${normalized}/${rel}`;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

async function realCwdOrThrow(cwd: string): Promise<string> {
  try {
    return await realpath(cwd);
  } catch (err) {
    throw new Error(`工作目录不可访问: ${cwd}（${errorMessage(err)}）`);
  }
}

function assertInside(realRoot: string, target: string, input: string): void {
  try {
    resolveWithin(realRoot, target);
  } catch {
    throw new PathEscapeError(`路径逃逸（符号链接）: ${input}`);
  }
}

function escapeRegExp(char: string): string {
  return /[.+^${}()|\\\]]/.test(char) ? `\\${char}` : char;
}

function isCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}
