import type { HarnessEvent } from './events';
import type { RiskLevel, ToolResult, ToolSpec } from './types';

/**
 * 平台 Shell 描述符。
 *
 * 内核在契约中持有它，具体探测由 `@once-harness/platform` 实现。
 * 这样工具实现无需判断 `process.platform`，只认这个结构。
 */
export interface ShellDescriptor {
  readonly platform: 'darwin' | 'win32' | 'linux' | 'unknown';
  readonly kind: 'zsh' | 'bash' | 'pwsh' | 'powershell' | 'cmd';
  readonly executable: string;
  /** 构造执行脚本所需的命令行参数。 */
  buildArgs(script: string): string[];
}

export interface ToolContext {
  readonly agentId: string;
  readonly turnId: string;
  readonly cwd: string;
  readonly shell: ShellDescriptor;
  readonly signal: AbortSignal;
  emit(event: HarnessEvent): void;
}

export interface Tool {
  readonly spec: ToolSpec;
  /** 只读工具声明 parallel 后可与同类并发；默认 exclusive 串行。 */
  readonly concurrency?: 'parallel' | 'exclusive';
  /** 默认 ask，避免新工具默认获得写权限。 */
  readonly risk?: RiskLevel;
  /** 生成人类可读的操作摘要，用于审批界面。默认回退到工具名 + 参数。 */
  summarize?(input: unknown): string;
  execute(input: unknown, context: ToolContext): Promise<ToolResult>;
}

export function defaultSummary(toolName: string, input: unknown): string {
  const detail = JSON.stringify(input ?? {}, null, 0);
  const clipped = detail.length > 200 ? `${detail.slice(0, 200)}…` : detail;
  return `${toolName} ${clipped}`;
}
