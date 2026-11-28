/** 宿主日志：写 stderr，避免污染 CLI 的 stdout 协议输出。 */

import type { Logger } from '@once/kernel';

export interface LoggerOptions {
  debug?: boolean;
  stream?: NodeJS.WritableStream;
}

export function createConsoleLogger(options: LoggerOptions = {}): Logger {
  const stream = options.stream ?? process.stderr;
  const debugEnabled = options.debug ?? process.env.ONCE_DEBUG === '1';
  const write = (level: string, message: string, data?: unknown): void => {
    const suffix = data === undefined ? '' : ` ${safeJson(data)}`;
    stream.write(`[once:${level}] ${message}${suffix}\n`);
  };
  return {
    debug: (message, data) => {
      if (debugEnabled) write('debug', message, data);
    },
    info: (message, data) => write('info', message, data),
    warn: (message, data) => write('warn', message, data),
    error: (message, data) => write('error', message, data),
  };
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
