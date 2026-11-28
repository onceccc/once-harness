/** 路径安全与 Windows 长路径。 */

import { isAbsolute, relative, resolve, sep, win32 } from 'node:path';
import { currentPlatform, type AnyPlatform } from './platform.js';

export class PathEscapeError extends Error {
  readonly code = 'path_escape';

  constructor(message: string) {
    super(message);
    this.name = 'PathEscapeError';
  }
}

/**
 * 解析 root 内的 target，拒绝词法逃逸。
 * 注意：这是纯词法检查；符号链接逃逸由文件工具在访问前额外 realpath 校验。
 */
export function resolveWithin(root: string, target: string): string {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(resolvedRoot, target);
  const rel = relative(resolvedRoot, resolvedTarget);
  if (rel === '') return resolvedTarget;
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new PathEscapeError(`路径逃逸: ${target} 不在 ${root} 内`);
  }
  return resolvedTarget;
}

export interface LongPathOptions {
  platform?: AnyPlatform;
  /** Windows 默认 260 字符阈值。 */
  maxLength?: number;
}

/**
 * Windows 超长绝对路径加 \\?\ 前缀；UNC 转为 \\?\UNC\。
 * 非 Windows 或相对路径原样返回。
 */
export function toLongPath(input: string, options: LongPathOptions = {}): string {
  const platform = options.platform ?? currentPlatform();
  const maxLength = options.maxLength ?? 260;
  if (platform !== 'win32') return input;
  if (input.length < maxLength) return input;
  if (input.startsWith('\\\\?\\') || input.startsWith('\\\\.\\')) return input;

  const normalized = input.replaceAll('/', '\\');
  if (normalized.startsWith('\\\\')) return `\\\\?\\UNC\\${normalized.slice(2)}`;
  if (!win32.isAbsolute(normalized)) return input;
  return `\\\\?\\${normalized}`;
}
