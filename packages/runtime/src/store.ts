import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { HarnessEvent, Session, SessionSnapshot } from '@once-harness/core';

export interface JsonlStoreOptions {
  rootDir: string;
}

/**
 * 基于 JSONL 的持久化。
 *
 * 选型理由：
 * - 追加写天然适配事件流，崩溃时最多丢失最后一行，不会损坏整个文件。
 * - 纯文本可直接 grep / tail 排查问题，无需额外工具。
 * - 按 agentId 分区，为多 Agent 编排预留（见需求文档 5.2）。
 *
 * 刻意不引入 SQLite：M1 阶段的数据量下，引入数据库只会增加迁移与并发管理成本。
 */
export class JsonlStore {
  private readonly rootDir: string;

  constructor(options: JsonlStoreOptions) {
    this.rootDir = options.rootDir;
  }

  sessionDir(agentId: string, sessionId: string): string {
    return join(this.rootDir, 'agents', agentId, 'sessions', sessionId);
  }

  private eventsPath(agentId: string, sessionId: string): string {
    return join(this.sessionDir(agentId, sessionId), 'events.jsonl');
  }

  private checkpointPath(agentId: string, sessionId: string): string {
    return join(this.sessionDir(agentId, sessionId), 'checkpoint.json');
  }

  /**
   * 追加一条事件。
   *
   * agentId / sessionId 必须由调用方显式提供：内核事件只携带 turnId，
   * 不含会话标识，若由 store 猜测会导致所有会话写到同一目录。
   * 调用方应保证同一会话的事件串行写入。
   */
  async appendEvent(agentId: string, sessionId: string, event: HarnessEvent): Promise<void> {
    const target = this.eventsPath(agentId, sessionId);
    await this.ensureDir(dirname(target));
    await appendFile(target, `${JSON.stringify(event)}\n`, 'utf8');
  }

  async readEvents(agentId: string, sessionId: string): Promise<HarnessEvent[]> {
    const target = this.eventsPath(agentId, sessionId);
    try {
      const content = await readFile(target, 'utf8');
      return content
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as HarnessEvent);
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
  }

  /** 写入检查点快照，用于进程异常退出后的恢复。 */
  async saveCheckpoint(session: Session): Promise<void> {
    const target = this.checkpointPath(session.agentId, session.id);
    await this.ensureDir(dirname(target));
    await writeFile(target, JSON.stringify(session.snapshot(), null, 2), 'utf8');
  }

  async loadCheckpoint(agentId: string, sessionId: string): Promise<SessionSnapshot | null> {
    const target = this.checkpointPath(agentId, sessionId);
    try {
      const content = await readFile(target, 'utf8');
      return JSON.parse(content) as SessionSnapshot;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  private async ensureDir(target: string): Promise<void> {
    await mkdir(target, { recursive: true });
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'ENOENT';
}
