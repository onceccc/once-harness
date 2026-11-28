/** UTF-8 编解码与子进程环境。 */

import { currentPlatform, type AnyPlatform } from './platform.js';

export class EncodingError extends Error {
  readonly code = 'invalid_utf8';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'EncodingError';
  }
}

/** 严格 UTF-8 解码；保留 BOM（交由文件工具决定是否剥离）；非法字节抛 EncodingError。 */
export function decodeUtf8(data: Uint8Array | ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch (err) {
    throw new EncodingError('输入不是合法的 UTF-8', { cause: err });
  }
}

/** 宽容解码：非法字节替换为 U+FFFD。 */
export function decodeUtf8Lossy(data: Uint8Array | ArrayBuffer): string {
  return new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(data);
}

export function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export interface Utf8EnvOptions {
  base?: NodeJS.ProcessEnv;
  platform?: AnyPlatform;
}

/**
 * 子进程 UTF-8 环境：不动用调用方对象；设置 Python 的 UTF-8 模式，
 * POSIX 在完全没有 locale 时补一个 UTF-8 LANG。Windows 还需要命令前缀，
 * 见 shell.ts 的 utf8ShellCommand。
 */
export function utf8Env(options: Utf8EnvOptions = {}): NodeJS.ProcessEnv {
  const base = options.base ?? process.env;
  const platform = options.platform ?? currentPlatform();
  const env: NodeJS.ProcessEnv = {
    ...base,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
  };
  if (platform !== 'win32' && !env.LANG && !env.LC_ALL) {
    env.LANG = 'en_US.UTF-8';
  }
  return env;
}
