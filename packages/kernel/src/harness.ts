/** 内核门面：宿主装配插件、创建会话、驱动 turn、订阅事件的唯一入口。 */

import type { ApprovalHandler } from './dispatch.js';
import {
  EventBus,
  type EmitEvent,
  type EventInit,
  type HarnessEvent,
  type StoredEvent,
} from './events.js';
import { HookBus } from './hooks.js';
import { runTurn, type TurnOutcome } from './loop.js';
import type { SessionView, TurnEndReason, Usage, UserInput } from './messages.js';
import { PluginOperations } from './operations.js';
import type { Command, PluginContext } from './plugin.js';
import { Registry } from './registry.js';
import { Session, type SessionFallback } from './session.js';
import {
  HarnessError,
  resolveLimits,
  silentLogger,
  type Limits,
  type Logger,
} from './utils.js';

export interface HarnessOptions {
  harnessVersion: string;
  newId: (prefix: string) => string;
  limits?: Partial<Limits>;
  logger?: Logger;
  now?: () => number;
  defaultProviderId?: string;
  approve?: ApprovalHandler;
  plugins?: readonly string[];
}

export interface TurnResult {
  sessionId: string;
  turnId: string;
  reason: TurnEndReason;
  usage?: Usage;
  error?: string;
}

export interface SessionHandle {
  readonly id: string;
  view(): SessionView;
  run(input: UserInput | string): Promise<TurnResult>;
  cancel(): boolean;
  lastSeq(): number;
}

export interface CreateSessionInput {
  cwd: string;
  model: string;
  id?: string;
}

export interface PluginContextOptions {
  id: string;
  dataDir: string;
  config?: Readonly<Record<string, unknown>>;
  logger?: Logger;
}

export interface RevokePluginOptions {
  /** onDispose 清理的超时；超时后仍强制撤销贡献。 */
  timeoutMs?: number;
}

export interface Harness {
  readonly events: EventBus;
  readonly registry: Registry;
  readonly hooks: HookBus;
  readonly operations: PluginOperations;
  readonly limits: Limits;

  subscribe(handler: (event: HarnessEvent) => void): () => void;
  createSession(input: CreateSessionInput): Promise<SessionHandle>;
  /** 切换会话模型；写入 durable 事件，重启后由重放沿用。活跃 turn 中拒绝。 */
  setSessionModel(sessionId: string, model: string): string;
  replaySession(events: readonly StoredEvent[], fallback: SessionFallback): Promise<SessionHandle>;
  runTurn(sessionId: string, input: UserInput | string): Promise<TurnResult>;
  cancelTurn(turnId: string): boolean;
  /** 当前活跃 turn；宿主据 reload 策略决定拒绝或 force 中止。 */
  activeTurnIds(): string[];
  invokeCommand(
    sessionId: string,
    name: string,
    args: string,
  ): Promise<{ content?: string; submit?: string }>;

  createPluginContext(opts: PluginContextOptions): PluginContext;
  commitPlugin(owner: string): void;
  revokePlugin(owner: string, opts?: RevokePluginOptions): Promise<void>;
  suspendPlugin(owner: string, suspended: boolean): void;
  setPluginIds(ids: readonly string[]): void;
  setApprovalHandler(handler: ApprovalHandler): void;
}

interface SessionEntry {
  session: Session;
  controller?: AbortController;
  turnId?: string;
}

interface PluginRecord {
  disposers: Array<() => void | Promise<void>>;
  staging: boolean;
  revoked: boolean;
}

const denyByDefault: ApprovalHandler = async () => ({
  allowed: false,
  reason: '没有可用的审批客户端',
});

export function createHarness(options: HarnessOptions): Harness {
  const log = options.logger ?? silentLogger;
  const limits = resolveLimits(options.limits);
  const events = new EventBus({ now: options.now, log });
  const operations = new PluginOperations();
  const hooks = new HookBus(log, operations);
  const registry = new Registry();
  const sessions = new Map<string, SessionEntry>();
  const activeTurns = new Map<string, SessionEntry>();
  const plugins = new Map<string, PluginRecord>();
  let approve = options.approve ?? denyByDefault;
  let pluginIds: readonly string[] = options.plugins ?? [];

  const emit: EmitEvent = (init: EventInit) => events.emit(init);

  const makeHandle = (entry: SessionEntry): SessionHandle => ({
    id: entry.session.id,
    view: () => entry.session.view(),
    async run(input) {
      return harness.runTurn(entry.session.id, input);
    },
    cancel() {
      if (!entry.turnId) return false;
      return harness.cancelTurn(entry.turnId);
    },
    lastSeq: () => entry.session.lastSeq,
  });

  const harness: Harness = {
    events,
    registry,
    hooks,
    operations,
    limits,

    subscribe(handler) {
      return events.subscribe('@host', handler);
    },

    async createSession(input) {
      const id = input.id ?? options.newId('session');
      if (sessions.has(id)) {
        throw new HarnessError('conflict', `会话已存在: ${id}`);
      }
      const session = new Session({ id, cwd: input.cwd, model: input.model });
      const entry: SessionEntry = { session };
      sessions.set(session.id, entry);
      const created = events.emit({
        type: 'session.created',
        sessionId: session.id,
        durable: true,
        cwd: session.cwd,
        model: session.model,
        harnessVersion: options.harnessVersion,
        plugins: [...pluginIds],
      });
      session.apply(created);
      await hooks.run(
        'session.start',
        { session: session.view() },
        { sessionId: session.id, log },
      );
      return makeHandle(entry);
    },

    setSessionModel(sessionId, model) {
      const entry = sessions.get(sessionId);
      if (!entry) throw new HarnessError('unknown_session', `未知会话: ${sessionId}`);
      if (!model) throw new HarnessError('invalid_model', '模型不能为空');
      if (entry.controller) {
        throw new HarnessError('session_busy', `会话 ${sessionId} 已有活跃 turn`);
      }
      if (entry.session.model === model) return model;
      const changed = events.emit({
        type: 'session.model.changed',
        sessionId,
        durable: true,
        model,
      });
      entry.session.apply(changed);
      return model;
    },

    async replaySession(stored, fallback) {
      const targetId = fallback.id ?? stored[0]?.sessionId;
      const relevant = targetId ? stored.filter((event) => event.sessionId === targetId) : stored;
      const session = Session.replay(relevant, {
        ...fallback,
        ...(targetId ? { id: targetId } : {}),
      });
      if (sessions.has(session.id)) {
        throw new HarnessError('conflict', `会话已存在: ${session.id}`);
      }
      const entry: SessionEntry = { session };
      sessions.set(session.id, entry);
      events.restoreSeq(session.id, session.lastSeq);
      await hooks.run(
        'session.start',
        { session: session.view() },
        { sessionId: session.id, log },
      );
      return makeHandle(entry);
    },

    async runTurn(sessionId, rawInput) {
      const entry = sessions.get(sessionId);
      if (!entry) throw new HarnessError('unknown_session', `未知会话: ${sessionId}`);
      if (entry.controller) {
        throw new HarnessError('session_busy', `会话 ${sessionId} 已有活跃 turn`);
      }
      const input: UserInput = typeof rawInput === 'string' ? { text: rawInput } : rawInput;
      const turnId = options.newId('turn');
      const controller = new AbortController();
      entry.controller = controller;
      entry.turnId = turnId;
      activeTurns.set(turnId, entry);

      try {
        const started = events.emit({
          type: 'turn.started',
          sessionId,
          turnId,
          durable: true,
          input,
        });
        entry.session.apply(started);
        const outcome: TurnOutcome = await runTurn(
          entry.session,
          turnId,
          input,
          controller.signal,
          {
            registry,
            hooks,
            emit,
            limits,
            log,
            operations,
            model: entry.session.model,
            ...(options.defaultProviderId ? { defaultProviderId: options.defaultProviderId } : {}),
            approve,
          },
        );
        return {
          sessionId,
          turnId,
          reason: outcome.reason,
          ...(outcome.usage ? { usage: outcome.usage } : {}),
          ...(outcome.error ? { error: outcome.error } : {}),
        };
      } finally {
        entry.controller = undefined;
        entry.turnId = undefined;
        activeTurns.delete(turnId);
      }
    },

    cancelTurn(turnId) {
      const entry = activeTurns.get(turnId);
      if (!entry?.controller) return false;
      entry.controller.abort();
      return true;
    },

    activeTurnIds() {
      return [...activeTurns.keys()];
    },

    async invokeCommand(sessionId, name, args) {
      const entry = sessions.get(sessionId);
      if (!entry) throw new HarnessError('unknown_session', `未知会话: ${sessionId}`);
      const resolved = registry.resolveCommandWithOwner(name);
      if (!resolved) {
        throw new HarnessError('unknown_command', `未知命令或命令已卸载: ${name}`);
      }
      const command: Command = resolved.command;
      const operation = operations.begin(resolved.owner, 'command');
      try {
        const running = command.run({
          session: entry.session.view(),
          args,
          log,
          signal: operation.signal,
        });
        return await raceAbort(running, operation.signal);
      } finally {
        operation.end();
      }
    },

    createPluginContext(opts) {
      if (plugins.has(opts.id)) {
        throw new HarnessError('conflict', `插件已装载或正在装载: ${opts.id}`);
      }
      registry.beginStaging(opts.id);
      hooks.beginStaging(opts.id);
      events.beginStaging(opts.id);
      const record: PluginRecord = { disposers: [], staging: true, revoked: false };
      plugins.set(opts.id, record);
      const pluginLog = opts.logger ?? log;
      const config = opts.config ?? {};
      const assertAlive = (): void => {
        if (record.revoked) {
          throw new HarnessError('plugin_unloaded', `插件 ${opts.id} 已卸载`);
        }
      };

      const ctx: PluginContext = {
        id: opts.id,
        dataDir: opts.dataDir,
        config,
        logger: pluginLog,
        inspect: () => registry.snapshot(),
        resolveProvider: (model) => {
          assertAlive();
          return registry.resolveProvider(model);
        },
        registerTool: (tool) => {
          assertAlive();
          registry.stageTool(opts.id, tool);
        },
        registerProvider: (provider) => {
          assertAlive();
          registry.stageProvider(opts.id, provider);
        },
        registerCommand: (command) => {
          assertAlive();
          registry.stageCommand(opts.id, command);
        },
        registerStore: (store) => {
          assertAlive();
          registry.stageStore(opts.id, store);
        },
        on: (name, handler, hookOpts) => {
          assertAlive();
          return hooks.register(opts.id, name, handler, hookOpts);
        },
        subscribe: (handler) => {
          assertAlive();
          return events.subscribe(opts.id, handler);
        },
        onDispose: (fn) => {
          assertAlive();
          record.disposers.push(fn);
        },
        emit: (type, data, emitOpts) => {
          assertAlive();
          if (!type.startsWith('plugin:')) {
            throw new HarnessError(
              'invalid_plugin_event',
              `插件事件类型必须以 plugin: 开头: ${type}`,
            );
          }
          const event = events.emit({
            type: type as `plugin:${string}`,
            sessionId: emitOpts?.sessionId ?? '',
            durable: emitOpts?.durable ?? false,
            data,
          });
          // durable 插件事件不改变消息历史，但必须推进会话的持久化序号，
          // 否则 live lastSeq 与重放结果会不一致。
          if (event.durable && event.sessionId) {
            sessions.get(event.sessionId)?.session.apply(event);
          }
        },
      };
      return ctx;
    },

    commitPlugin(owner) {
      const record = plugins.get(owner);
      if (!record?.staging) {
        throw new HarnessError('staging_closed', `插件 ${owner} 不在 setup 阶段`);
      }
      try {
        registry.commit(owner);
        hooks.commit(owner);
        events.commit(owner);
        record.staging = false;
      } catch (err) {
        registry.rollback(owner);
        hooks.rollback(owner);
        events.rollback(owner);
        // 保留 record：宿主仍会调用 revokePlugin，让 setup 阶段注册的
        // onDispose 资源被清理；贡献此时已全部回滚，ctx 也不再接受注册。
        record.staging = false;
        record.revoked = true;
        throw err;
      }
    },

    async revokePlugin(owner, opts) {
      const record = plugins.get(owner);
      if (record) {
        plugins.delete(owner);
        record.revoked = true;
        const dispose = async (): Promise<void> => {
          for (let index = record.disposers.length - 1; index >= 0; index--) {
            const disposer = record.disposers[index];
            if (!disposer) continue;
            try {
              await disposer();
            } catch (err) {
              log.warn(`插件 dispose 失败: ${owner}`, { error: err });
            }
          }
        };
        const timeoutMs = opts?.timeoutMs ?? 0;
        if (timeoutMs > 0) {
          try {
            await withTimeout(dispose(), timeoutMs, `插件 ${owner} 清理`);
          } catch (err) {
            log.warn(`插件 ${owner} 清理超时（${timeoutMs}ms），强制撤销`, { error: err });
          }
        } else {
          await dispose();
        }
      }
      registry.revoke(owner);
      hooks.revokeOwner(owner);
      events.revokeOwner(owner);
      operations.revoke(owner);
    },

    suspendPlugin(owner, suspended) {
      registry.suspend(owner, suspended);
      hooks.suspendOwner(owner, suspended);
      events.suspendOwner(owner, suspended);
    },

    setPluginIds(ids) {
      pluginIds = [...ids];
    },

    setApprovalHandler(handler) {
      approve = handler;
    },
  };

  return harness;
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  // abort 获胜后底层命令可能仍会失败；提前标记为已处理，避免 unhandled rejection。
  promise.catch(() => undefined);
  if (signal.aborted) {
    return Promise.reject(new HarnessError('aborted', '命令随插件卸载中止'));
  }
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      signal.addEventListener(
        'abort',
        () => reject(new HarnessError('aborted', '命令随插件卸载中止')),
        { once: true },
      );
    }),
  ]);
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
