/** 纯展示辅助：时间、标题、JSON、diff 分色。全部返回文本，调用方只写 textContent。 */

import type { UiSessionStatus, UiSessionSummary } from '@once/ui-sdk';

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
export function sessionTitle(summary: UiSessionSummary): string {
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

export function statusLabel(status: UiSessionStatus | undefined, running: boolean): string {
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

/** 内置插件的一行说明；与 plugins/* 的 package.json description 保持一致。 */
const PLUGIN_DESCRIPTIONS: Readonly<Record<string, string>> = {
  '@once/plugin-context-budget': '长会话按 token 预算压缩上下文',
  '@once/plugin-demo-mock-provider': '离线演示模型：hello / write: 脚本',
  '@once/plugin-demo-tools': '演示工具：echo 与 demo_write（不落盘）',
  '@once/plugin-demo-policy': '演示策略：只读放行、写入询问',
  '@once/plugin-demo-prompt': '演示提示词：最小系统提示',
  '@once/plugin-policy-default': '默认策略：只读放行、写入询问、高危拒绝',
  '@once/plugin-prompt-default': '默认提示词：系统段、工作目录与平台',
  '@once/plugin-provider-anthropic': 'Anthropic Messages API：流式文本与工具',
  '@once/plugin-provider-openai': 'OpenAI 兼容 API：支持 DeepSeek 等网关',
  '@once/plugin-store-jsonl': 'JSONL 会话存储：恢复、锁与崩溃容错',
  '@once/plugin-tools-fs': '文件工具：read / write / edit / glob / grep',
  '@once/plugin-tools-shell': 'Shell 工具：执行命令、超时与终止进程树',
  '@once/plugin-mcp-bridge': 'MCP Bridge：连接 stdio 服务并注册工具',
  '@once/plugin-audit-export': '审计导出：本地 JSONL 记录，默认关闭',
  '@once/plugin-sidecar': '进程隔离：在 sidecar 子进程运行插件',
};

/** 第三方插件没有内置说明时返回 undefined，界面只显示名称。 */
export function pluginDescription(id: string): string | undefined {
  return PLUGIN_DESCRIPTIONS[id];
}
