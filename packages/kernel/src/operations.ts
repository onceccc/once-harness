/** 插件在途操作：drain 时等待或中止。内核只计数与发信号，不决定生命周期策略。 */

export type PluginOperationKind = 'tool' | 'provider' | 'command' | 'hook';

export interface PluginOperation {
  readonly owner: string;
  readonly kind: PluginOperationKind;
  readonly signal: AbortSignal;
  /** 幂等；操作结束时必须调用。 */
  end(): void;
}

export interface PluginBusySnapshot {
  total: number;
  tool: number;
  provider: number;
  command: number;
  hook: number;
}

export interface WaitPluginIdleOptions {
  /** 超时时间；<= 0 表示不设超时，一直等到归零。 */
  timeoutMs?: number;
  /** 只等待这些类型；省略表示全部。 */
  kinds?: readonly PluginOperationKind[];
}

interface OperationRecord {
  readonly owner: string;
  readonly kind: PluginOperationKind;
  readonly controller: AbortController;
}

export class PluginOperations {
  private readonly operations = new Set<OperationRecord>();
  private readonly waiters = new Map<string, Set<() => void>>();

  begin(owner: string, kind: PluginOperationKind): PluginOperation {
    const record: OperationRecord = { owner, kind, controller: new AbortController() };
    this.operations.add(record);
    let ended = false;
    return {
      owner,
      kind,
      signal: record.controller.signal,
      end: () => {
        if (ended) return;
        ended = true;
        this.operations.delete(record);
        this.releaseWaiters(owner);
      },
    };
  }

  count(owner: string, kinds?: readonly PluginOperationKind[]): number {
    let total = 0;
    for (const record of this.operations) {
      if (record.owner === owner && matches(record.kind, kinds)) total++;
    }
    return total;
  }

  snapshot(owner: string): PluginBusySnapshot {
    const result: PluginBusySnapshot = { total: 0, tool: 0, provider: 0, command: 0, hook: 0 };
    for (const record of this.operations) {
      if (record.owner !== owner) continue;
      result.total++;
      result[record.kind]++;
    }
    return result;
  }

  /** 中止该插件的在途操作，返回受影响数量。 */
  abort(owner: string, reason?: unknown): number {
    let count = 0;
    for (const record of this.operations) {
      if (record.owner !== owner) continue;
      count++;
      if (!record.controller.signal.aborted) record.controller.abort(reason);
    }
    return count;
  }

  /**
   * 等待在途操作归零；超时返回 false。
   * 只等待 kinds 指定的类型（abort 模式下钩子不阻塞卸载）。
   */
  wait(owner: string, options: WaitPluginIdleOptions = {}): Promise<boolean> {
    const kinds = options.kinds;
    if (this.count(owner, kinds) === 0) return Promise.resolve(true);
    const timeoutMs = options.timeoutMs ?? 0;

    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (idle: boolean): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        const set = this.waiters.get(owner);
        if (set) {
          set.delete(check);
          if (set.size === 0) this.waiters.delete(owner);
        }
        resolve(idle);
      };
      const check = (): void => {
        if (this.count(owner, kinds) === 0) finish(true);
      };
      const set = this.waiters.get(owner) ?? new Set<() => void>();
      set.add(check);
      this.waiters.set(owner, set);
      if (timeoutMs > 0) timer = setTimeout(() => finish(false), timeoutMs);
      check();
    });
  }

  /** 撤销插件：中止并移除它的全部操作记录，唤醒等待者。 */
  revoke(owner: string): void {
    for (const record of [...this.operations]) {
      if (record.owner !== owner) continue;
      if (!record.controller.signal.aborted) record.controller.abort();
      this.operations.delete(record);
    }
    this.releaseWaiters(owner);
  }

  private releaseWaiters(owner: string): void {
    const set = this.waiters.get(owner);
    if (!set) return;
    for (const check of [...set]) check();
  }
}

function matches(kind: PluginOperationKind, kinds?: readonly PluginOperationKind[]): boolean {
  if (!kinds) return true;
  return kinds.includes(kind);
}
