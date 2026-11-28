/**
 * 插件生命周期：状态机、装载原子性、drain（wait/abort）、dispose 超时与失败隔离。
 * 内核只提供 suspend / revoke / 在途操作计数；这里决定卸载策略。
 */

import {
  errorMessage,
  type Harness,
  type Logger,
  type Plugin,
  type PluginStateName,
} from '@once/kernel';

export type HostPluginState = PluginStateName;

export interface PluginState {
  id: string;
  state: HostPluginState;
  lastError?: string;
  source?: string;
}

export type PluginDrainMode = 'wait' | 'abort';

export interface DrainPluginOptions {
  /** wait（默认）等待在途操作；abort 立即触发取消信号。 */
  mode?: PluginDrainMode;
  /** 覆盖该插件的 drain 超时。 */
  timeoutMs?: number;
  /** 有活跃会话时强制卸载 store。 */
  force?: boolean;
}

export type PluginLifecycleErrorCode = 'unknown_plugin' | 'store_in_use' | 'plugin_busy';

export class PluginLifecycleError extends Error {
  readonly code: PluginLifecycleErrorCode;

  constructor(code: PluginLifecycleErrorCode, message: string) {
    super(message);
    this.name = 'PluginLifecycleError';
    this.code = code;
  }
}

export interface PluginActivateOptions {
  config?: Readonly<Record<string, unknown>>;
  dataDir: string;
  /** enable / reload 时复用已 unloaded / failed / skipped 的记录。 */
  reuse?: boolean;
}

export interface PluginLifecycleOptions {
  harness: Harness;
  logger: Logger;
  defaults: {
    setupTimeoutMs: number;
    drainTimeoutMs: number;
    disposeTimeoutMs: number;
  };
  pluginsConfig: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** store 插件被迫卸载前必须 flush；失败只记日志。 */
  beforeStoreUnload?(): Promise<void>;
  afterStoreUnload?(): void;
  isStoreOwner(id: string): boolean;
  liveSessionCount(): number;
  onChange?(state: PluginState): void;
}

interface PluginRecord {
  id: string;
  state: HostPluginState;
  source?: string;
  lastError?: string;
  plugin?: Plugin;
  draining?: Promise<PluginState>;
}

const DRAIN_ABORT_GRACE_MS = 1_000;
const TERMINAL_STATES: ReadonlySet<HostPluginState> = new Set([
  'unloaded',
  'failed',
  'skipped',
]);

export class PluginLifecycle {
  private readonly records: PluginRecord[] = [];

  constructor(private readonly options: PluginLifecycleOptions) {}

  states(): PluginState[] {
    return this.records.map((record) => this.copy(record));
  }

  activeIds(): string[] {
    return this.records.filter((record) => record.state === 'active').map((record) => record.id);
  }

  get(id: string): PluginState | undefined {
    const record = this.records.find((item) => item.id === id);
    return record ? this.copy(record) : undefined;
  }

  /** 删除已终止记录（插件卸载并从安装目录移除后）。 */
  forget(id: string): void {
    const index = this.records.findIndex(
      (item) => item.id === id && TERMINAL_STATES.has(item.state),
    );
    if (index >= 0) this.records.splice(index, 1);
    this.options.harness.setPluginIds(this.activeIds());
  }

  /** 装载单个插件：discovered → loading → active / failed。永不抛错。 */
  async activate(plugin: Plugin, source: string, options: PluginActivateOptions): Promise<PluginState> {
    const id = typeof plugin.id === 'string' ? plugin.id : '';
    if (!id) return this.failSynthetic('<unnamed>', '插件缺少 id', source);

    let record: PluginRecord | undefined;
    const existing = this.records.find((item) => item.id === id);
    if (existing) {
      if (!options.reuse || !TERMINAL_STATES.has(existing.state)) {
        return this.failSynthetic(id, '插件 id 重复', source);
      }
      record = existing;
      record.state = 'discovered';
      record.lastError = undefined;
      record.plugin = undefined;
      record.draining = undefined;
      record.source = source;
    } else {
      record = { id, state: 'discovered', source };
      this.records.push(record);
    }
    record.state = 'loading';
    const setupTimeoutMs = this.timeoutFor(id, 'setupTimeoutMs', this.options.defaults.setupTimeoutMs);
    const disposeTimeoutMs = this.timeoutFor(
      id,
      'disposeTimeoutMs',
      this.options.defaults.disposeTimeoutMs,
    );

    let contextCreated = false;
    try {
      const ctx = this.options.harness.createPluginContext({
        id,
        dataDir: options.dataDir,
        config: options.config ?? {},
        logger: this.options.logger,
      });
      contextCreated = true;

      const setup = Promise.resolve().then(() => plugin.setup(ctx));
      try {
        await withTimeout(setup, setupTimeoutMs, `插件 ${id} setup`);
      } catch (err) {
        if (err instanceof TimeoutError) {
          // 超时后 setup 仍可能继续调用注册接口；暂存区已被撤销，迟到调用只会失败。
          void setup.then(
            () => this.options.logger.warn(`插件 ${id} setup 超时后完成，迟到的注册已被忽略`),
            (late: unknown) =>
              this.options.logger.warn(`插件 ${id} setup 超时后失败，迟到的注册已被忽略`, {
                error: errorMessage(late),
              }),
          );
        }
        throw err;
      }

      this.options.harness.commitPlugin(id);
      record.plugin = plugin;
      this.transition(record, 'active');
      return this.copy(record);
    } catch (err) {
      if (contextCreated) {
        try {
          await this.options.harness.revokePlugin(id, { timeoutMs: disposeTimeoutMs });
        } catch (rollbackError) {
          this.options.logger.warn(`插件回滚失败: ${id}`, { error: rollbackError });
        }
      }
      record.plugin = undefined;
      this.transition(record, 'failed', errorMessage(err));
      return this.copy(record);
    }
  }

  /** 记录无法解析/加载的配置项，或 enable 重试失败。 */
  markFailed(id: string, error: unknown, source: string): PluginState {
    return this.markTerminal(id, 'failed', errorMessage(error), source);
  }

  markSkipped(id: string, reason: string, source: string): PluginState {
    return this.markTerminal(id, 'skipped', reason, source);
  }

  /**
   * drain：拒绝新调用 → 等待/中止在途操作 → dispose → 撤销贡献。
   * 同一插件并发调用共享同一个 drain Promise。
   */
  async drain(id: string, options: DrainPluginOptions = {}): Promise<PluginState> {
    const record = this.records.find(
      (item) => item.id === id && (item.state === 'active' || item.state === 'draining'),
    );
    if (!record) {
      const known = this.records.find((item) => item.id === id);
      if (known && (known.state === 'unloaded' || known.state === 'failed' || known.state === 'skipped')) {
        return this.copy(known);
      }
      throw new PluginLifecycleError('unknown_plugin', `未知插件: ${id}`);
    }
    if (record.draining) return record.draining;

    const task = this.performDrain(record, options);
    record.draining = task;
    try {
      return await task;
    } finally {
      record.draining = undefined;
    }
  }

  /** 反向卸载全部活跃插件；宿主关闭与存储初始化失败时使用。 */
  async unloadAll(options: { mode?: PluginDrainMode; force?: boolean } = {}): Promise<void> {
    for (let index = this.records.length - 1; index >= 0; index--) {
      const record = this.records[index];
      if (!record || (record.state !== 'active' && record.state !== 'draining')) continue;
      try {
        await this.drain(record.id, {
          mode: options.mode ?? 'abort',
          force: options.force ?? true,
        });
      } catch (err) {
        this.options.logger.warn(`插件卸载失败: ${record.id}`, { error: errorMessage(err) });
      }
    }
    this.options.harness.setPluginIds(this.activeIds());
  }

  private async performDrain(
    record: PluginRecord,
    options: DrainPluginOptions,
  ): Promise<PluginState> {
    const id = record.id;
    const isStore = this.options.isStoreOwner(id);
    if (isStore && !options.force) {
      const live = this.options.liveSessionCount();
      if (live > 0) {
        throw new PluginLifecycleError(
          'store_in_use',
          `插件 ${id} 正在为 ${live} 个会话提供存储；需要 force 才能卸载`,
        );
      }
    }

    // 1. 进入 draining，解析器与钩子调度立即忽略该插件。
    this.options.harness.suspendPlugin(id, true);
    this.transition(record, 'draining');

    // 2-3. 拒绝新调用后等待在途操作；wait 超时自动转 abort。
    const mode = options.mode ?? 'wait';
    const timeoutMs = options.timeoutMs ?? this.timeoutFor(
      id,
      'drainTimeoutMs',
      this.options.defaults.drainTimeoutMs,
    );
    const blockingKinds = ['tool', 'provider', 'command'] as const;
    let idle: boolean;
    if (mode === 'abort') {
      this.options.harness.operations.abort(id);
      idle = await this.options.harness.operations.wait(id, { timeoutMs, kinds: blockingKinds });
    } else {
      idle = await this.options.harness.operations.wait(id, { timeoutMs });
      if (!idle) {
        this.options.logger.warn(
          `插件 ${id} drain 超时（${timeoutMs}ms），转为 abort`,
          this.options.harness.operations.snapshot(id),
        );
        this.options.harness.operations.abort(id);
        idle = await this.options.harness.operations.wait(id, {
          timeoutMs: timeoutMs > 0 ? Math.min(timeoutMs, DRAIN_ABORT_GRACE_MS) : DRAIN_ABORT_GRACE_MS,
          kinds: blockingKinds,
        });
      }
    }
    if (!idle) {
      this.options.logger.warn(
        `插件 ${id} 卸载时仍有在途操作，强制撤销`,
        this.options.harness.operations.snapshot(id),
      );
    }

    // 4. store 特例：先 flush，再 dispose/关闭。
    if (isStore && this.options.beforeStoreUnload) {
      try {
        await this.options.beforeStoreUnload();
      } catch (err) {
        this.options.logger.warn(`插件 ${id} 卸载前 flush 失败`, { error: errorMessage(err) });
      }
    }

    const disposeTimeoutMs = this.timeoutFor(
      id,
      'disposeTimeoutMs',
      this.options.defaults.disposeTimeoutMs,
    );
    await this.disposePlugin(record, disposeTimeoutMs);

    // 5. 原子撤销全部贡献；onDispose 清理也受 dispose 超时保护。
    await this.options.harness.revokePlugin(id, { timeoutMs: disposeTimeoutMs });
    if (isStore) this.options.afterStoreUnload?.();
    record.plugin = undefined;
    this.transition(record, 'unloaded');
    return this.copy(record);
  }

  private async disposePlugin(record: PluginRecord, timeoutMs: number): Promise<void> {
    const dispose = record.plugin?.dispose;
    if (!dispose) return;
    try {
      await withTimeout(
        Promise.resolve().then(() => dispose.call(record.plugin)),
        timeoutMs,
        `插件 ${record.id} dispose`,
      );
    } catch (err) {
      if (err instanceof TimeoutError) {
        this.options.logger.warn(
          `插件 ${record.id} dispose 超时（${timeoutMs}ms），疑似资源泄漏，继续强制撤销`,
        );
      } else {
        this.options.logger.warn(`插件 dispose 失败: ${record.id}`, {
          error: errorMessage(err),
        });
      }
    }
  }

  private markTerminal(
    id: string,
    state: 'failed' | 'skipped',
    message: string,
    source: string,
  ): PluginState {
    const existing = this.records.find(
      (item) => item.id === id && TERMINAL_STATES.has(item.state),
    );
    if (existing) {
      existing.plugin = undefined;
      existing.source = source;
      this.transition(existing, state, message);
      return this.copy(existing);
    }
    return this.failSynthetic(id, message, source, state);
  }

  private failSynthetic(
    id: string,
    message: string,
    source: string,
    state: 'failed' | 'skipped' = 'failed',
  ): PluginState {
    const record: PluginRecord = { id, state: 'discovered', source };
    this.records.push(record);
    this.transition(record, state, message);
    return this.copy(record);
  }

  private transition(
    record: PluginRecord,
    state: HostPluginState,
    lastError?: string,
  ): void {
    record.state = state;
    if (lastError !== undefined) record.lastError = lastError;
    else if (state === 'active' || state === 'unloaded' || state === 'draining') {
      record.lastError = undefined;
    }
    this.options.harness.setPluginIds(this.activeIds());
    const snapshot = this.options.harness.registry.snapshot();
    this.options.harness.events.emit({
      type: 'plugins.changed',
      sessionId: '',
      durable: false,
      id: record.id,
      state,
      ...(record.lastError ? { lastError: record.lastError } : {}),
      tools: snapshot.tools.map((tool) => tool.name),
      providers: snapshot.providers,
      commands: snapshot.commands,
    });
    this.options.onChange?.(this.copy(record));
  }

  private timeoutFor(
    id: string,
    key: 'setupTimeoutMs' | 'drainTimeoutMs' | 'disposeTimeoutMs',
    fallback: number,
  ): number {
    const raw = this.options.pluginsConfig[id]?.[key];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.floor(raw);
    return fallback;
  }

  private copy(record: PluginRecord): PluginState {
    return {
      id: record.id,
      state: record.state,
      ...(record.lastError ? { lastError: record.lastError } : {}),
      ...(record.source ? { source: record.source } : {}),
    };
  }
}

class TimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  if (ms <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`${label} 超时（${ms}ms）`)), ms);
    promise.then(
      (value) => {
        if (timer !== undefined) clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        if (timer !== undefined) clearTimeout(timer);
        reject(err);
      },
    );
  });
}
