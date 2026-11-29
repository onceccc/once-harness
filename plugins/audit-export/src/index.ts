/** 审计导出插件：把事件写入本地 JSONL（默认关闭），导出前脱敏，不发起网络请求。 */

import { appendFile, mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { definePlugin, type HarnessEvent, type Logger, type Plugin } from '@once/plugin-sdk';
import { redactValue } from './redact.js';

export const AUDIT_PLUGIN_ID = '@once/plugin-audit-export';

export { isSecretKey, redactText, redactValue, REDACTED } from './redact.js';

export type AuditMode = 'redacted' | 'metadata';

export interface AuditConfig {
  /** 默认 false：插件装载但不在配置中显式开启时不写任何文件。 */
  enabled: boolean;
  /** redacted 写完整事件（已脱敏）；metadata 只写类型与计数，适合轻量遥测。 */
  mode: AuditMode;
  /** 相对路径按插件 dataDir 解析。 */
  dir: string;
  /** 是否导出 transient 事件（流式增量）；默认只导出 durable。 */
  includeTransient: boolean;
  /** 是否额外按凭据形态替换字符串内容；默认 true。 */
  redactPatterns: boolean;
}

export const DEFAULT_AUDIT_CONFIG: AuditConfig = {
  enabled: false,
  mode: 'redacted',
  dir: 'audit',
  includeTransient: false,
  redactPatterns: true,
};

export function readAuditConfig(raw: Readonly<Record<string, unknown>>): AuditConfig {
  return {
    enabled: raw['enabled'] === true,
    mode: raw['mode'] === 'metadata' ? 'metadata' : 'redacted',
    dir: typeof raw['dir'] === 'string' && raw['dir'] !== '' ? raw['dir'] : DEFAULT_AUDIT_CONFIG.dir,
    includeTransient: raw['includeTransient'] === true,
    redactPatterns: raw['redactPatterns'] !== false,
  };
}

export interface AuditExporterOptions {
  dir: string;
  mode: AuditMode;
  includeTransient: boolean;
  redactPatterns: boolean;
  logger: Logger;
}

/** 串行写入器：订阅回调只入队，失败只告警一次，不阻塞主循环。 */
export class AuditExporter {
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  private warned = false;

  constructor(private readonly options: AuditExporterOptions) {}

  write(event: HarnessEvent): void {
    if (this.closed) return;
    if (!this.options.includeTransient && !event.durable) return;
    this.queue = this.queue.then(() => this.append(event)).catch((err: unknown) => {
      if (!this.warned) {
        this.warned = true;
        this.options.logger.warn(`审计导出失败（${this.options.dir}）：${message(err)}`);
      }
    });
  }

  /** 等待队列清空；之后不再接受新事件。 */
  async close(): Promise<void> {
    this.closed = true;
    await this.queue;
  }

  private async append(event: HarnessEvent): Promise<void> {
    const record =
      this.options.mode === 'metadata'
        ? summarize(event)
        : redactValue(event, this.options.redactPatterns);
    await mkdir(this.options.dir, { recursive: true, mode: 0o700 });
    await appendFile(join(this.options.dir, fileName(event.at)), `${JSON.stringify(record)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    this.warned = false;
  }
}

export function createAuditExportPlugin(): Plugin {
  return definePlugin({
    id: AUDIT_PLUGIN_ID,
    setup(ctx) {
      const config = readAuditConfig(ctx.config);
      if (!config.enabled) return;
      const dir = isAbsolute(config.dir) ? config.dir : join(ctx.dataDir, config.dir);
      const exporter = new AuditExporter({
        dir,
        mode: config.mode,
        includeTransient: config.includeTransient,
        redactPatterns: config.redactPatterns,
        logger: ctx.logger,
      });
      ctx.subscribe((event) => exporter.write(event));
      ctx.onDispose(() => exporter.close());
    },
  });
}

export const auditExportPlugin = createAuditExportPlugin();

export default auditExportPlugin;

function fileName(at: number): string {
  return `events-${new Date(at).toISOString().slice(0, 10)}.jsonl`;
}

/** metadata 模式：只保留类型、计数与决策，不写消息、工具输出或输入内容。 */
function summarize(event: HarnessEvent): Record<string, unknown> {
  const base: Record<string, unknown> = {
    at: event.at,
    seq: event.seq,
    sessionId: event.sessionId,
    type: event.type,
    durable: event.durable,
  };
  if (event.turnId !== undefined) base['turnId'] = event.turnId;
  switch (event.type) {
    case 'tool.requested':
      base['name'] = event.call.name;
      break;
    case 'tool.decided':
      base['name'] = event.name;
      base['decision'] = event.decision;
      break;
    case 'tool.completed':
      base['name'] = event.name;
      base['isError'] = event.isError;
      base['chars'] = event.content.length;
      break;
    case 'turn.finished':
      base['reason'] = event.reason;
      if (event.usage !== undefined) base['usage'] = event.usage;
      break;
    case 'message.committed':
      base['role'] = event.message.role;
      base['blocks'] = event.message.blocks.length;
      break;
    default:
      break;
  }
  return base;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
