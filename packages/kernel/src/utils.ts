/** 内核共享的日志、限制与结构化错误。 */

/** 内核契约版本：插件 manifest 的 apiVersion 必须与它相等。 */
export const API_VERSION = 1;

export interface Logger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export interface Limits {
  maxSteps: number;
  toolTimeoutMs: number;
  approvalTimeoutMs: number;
  maxToolOutputChars: number;
  maxParallelTools: number;
  setupTimeoutMs: number;
  drainTimeoutMs: number;
  disposeTimeoutMs: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxSteps: 40,
  toolTimeoutMs: 120_000,
  approvalTimeoutMs: 300_000,
  maxToolOutputChars: 30_000,
  maxParallelTools: 4,
  setupTimeoutMs: 5_000,
  drainTimeoutMs: 30_000,
  disposeTimeoutMs: 2_000,
};

export function resolveLimits(partial: Partial<Limits> | undefined): Limits {
  const merged = { ...DEFAULT_LIMITS, ...(partial ?? {}) };
  return {
    maxSteps: integerAtLeast(merged.maxSteps, DEFAULT_LIMITS.maxSteps, 1),
    toolTimeoutMs: integerAtLeast(merged.toolTimeoutMs, DEFAULT_LIMITS.toolTimeoutMs, 0),
    approvalTimeoutMs: integerAtLeast(
      merged.approvalTimeoutMs,
      DEFAULT_LIMITS.approvalTimeoutMs,
      0,
    ),
    maxToolOutputChars: integerAtLeast(
      merged.maxToolOutputChars,
      DEFAULT_LIMITS.maxToolOutputChars,
      0,
    ),
    maxParallelTools: integerAtLeast(
      merged.maxParallelTools,
      DEFAULT_LIMITS.maxParallelTools,
      1,
    ),
    setupTimeoutMs: integerAtLeast(merged.setupTimeoutMs, DEFAULT_LIMITS.setupTimeoutMs, 0),
    drainTimeoutMs: integerAtLeast(merged.drainTimeoutMs, DEFAULT_LIMITS.drainTimeoutMs, 0),
    disposeTimeoutMs: integerAtLeast(
      merged.disposeTimeoutMs,
      DEFAULT_LIMITS.disposeTimeoutMs,
      0,
    ),
  };
}

function integerAtLeast(value: number, fallback: number, min: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.floor(value));
}

export type ErrorCode =
  | 'session_busy'
  | 'invalid_model'
  | 'no_provider'
  | 'provider_error'
  | 'aborted'
  | 'tool_not_found'
  | 'tool_timeout'
  | 'conflict'
  | 'staging_closed'
  | 'invalid_plugin_event'
  | 'plugin_unloaded'
  | 'unknown_session'
  | 'unknown_command';

export class HarnessError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'HarnessError';
    this.code = code;
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

/** 合并同一 turn 内多步的用量。 */
export function mergeUsage(
  base: import('./messages.js').Usage | undefined,
  next: import('./messages.js').Usage | undefined,
): import('./messages.js').Usage | undefined {
  if (!base) return next;
  if (!next) return base;
  return {
    inputTokens: add(base.inputTokens, next.inputTokens),
    outputTokens: add(base.outputTokens, next.outputTokens),
    totalTokens: add(base.totalTokens, next.totalTokens),
    cacheReadTokens: add(base.cacheReadTokens, next.cacheReadTokens),
    cacheWriteTokens: add(base.cacheWriteTokens, next.cacheWriteTokens),
  };
}

function add(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a + b;
}
