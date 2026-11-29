/** 纯展示辅助：时间、标题、JSON、diff 分色。全部返回文本，调用方只写 textContent。 */

import type { SessionStatus, SessionSummary } from './types.js';

export function formatTime(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function shortId(id: string): string {
  return id.length <= 12 ? id : id.slice(-8);
}

/** 侧边栏标题：工作目录名优先，退化为短 id。 */
export function sessionTitle(summary: SessionSummary): string {
  const base = basename(summary.cwd);
  return base || shortId(summary.id);
}

export function basename(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part.length > 0);
  return parts.length > 0 ? (parts[parts.length - 1] ?? '') : '';
}

export function formatJson(value: unknown, maxLength = 2_000): string {
  if (value === undefined) return '';
  let text: string;
  try {
    text = JSON.stringify(value, null, 2);
  } catch {
    text = String(value);
  }
  if (text === undefined) return '';
  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}\n…（已截断）`;
}

export type DiffLineKind = 'add' | 'del' | 'hunk' | 'meta' | 'ctx';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

export function diffLines(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) {
      lines.push({ kind: 'meta', text: line });
    } else if (line.startsWith('@@')) {
      lines.push({ kind: 'hunk', text: line });
    } else if (line.startsWith('+')) {
      lines.push({ kind: 'add', text: line });
    } else if (line.startsWith('-')) {
      lines.push({ kind: 'del', text: line });
    } else {
      lines.push({ kind: 'ctx', text: line });
    }
  }
  return lines;
}

export function statusLabel(status: SessionStatus | undefined, running: boolean): string {
  if (running) return '运行中';
  if (status === 'interrupted') return '已中断';
  if (status === 'running') return '运行中';
  return '空闲';
}

export function toolStatusLabel(status: string): string {
  switch (status) {
    case 'streaming':
      return '准备中';
    case 'requested':
      return '待执行';
    case 'running':
      return '执行中';
    case 'done':
      return '完成';
    case 'error':
      return '失败';
    default:
      return status;
  }
}

export function riskLabel(risk: string | undefined, toolRisk?: string): string {
  const value = risk ?? toolRisk;
  if (value === 'high') return '高风险';
  if (value === 'medium') return '中风险';
  if (value === 'low') return '低风险';
  return '未知风险';
}

export function isNearBottom(element: { scrollTop: number; scrollHeight: number; clientHeight: number }): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight < 80;
}
