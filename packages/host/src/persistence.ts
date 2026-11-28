/** 将 durable 事件批量、按会话串行写入 SessionStore；失败只记日志。 */

import type { HarnessEvent, Logger, SessionStore } from '@once/kernel';

export class EventPersister {
  private buffer: HarnessEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private chain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly store: SessionStore,
    private readonly logger: Logger,
  ) {}

  add(event: HarnessEvent): void {
    if (this.closed || !event.durable || !event.sessionId) return;
    this.buffer.push(event);
    if (this.timer === undefined) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.flush();
      }, 0);
    }
  }

  flush(): Promise<void> {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.buffer.length === 0) return this.chain;

    const batch = this.buffer;
    this.buffer = [];
    const bySession = new Map<string, HarnessEvent[]>();
    for (const event of batch) {
      const list = bySession.get(event.sessionId);
      if (list) list.push(event);
      else bySession.set(event.sessionId, [event]);
    }

    const task = this.chain.then(async () => {
      for (const [sessionId, events] of bySession) {
        try {
          await this.store.append(sessionId, events);
        } catch (err) {
          this.logger.error(`会话事件写入失败: ${sessionId}`, {
            count: events.length,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    });
    this.chain = task.catch(() => undefined);
    return task;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.flush();
    await this.chain.catch(() => undefined);
  }
}
