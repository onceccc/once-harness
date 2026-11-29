/**
 * 宿主监管：fork、就绪握手、崩溃重启与退避。
 * 不依赖 Electron：main 注入 utilityProcess 适配器，测试注入 node:child_process。
 */

import type { HostEndpoint } from '@once/protocol';
import {
  isHostMessage,
  isLoopbackEndpoint,
  type HostMessage,
  type ParentMessage,
} from './ipc.js';

export type HostSupervisorState =
  | 'starting'
  | 'ready'
  | 'restarting'
  | 'stopping'
  | 'stopped'
  | 'failed';

export interface HostSupervisorSnapshot {
  state: HostSupervisorState;
  endpoint?: HostEndpoint;
  /** 已安排的重启次数（含首次崩溃）。 */
  restarts: number;
  lastError?: string;
  pid?: number;
}

/** 子进程能力子集；Electron utilityProcess 与 node:child_process 都满足。 */
export interface HostChild {
  readonly pid?: number;
  postMessage(message: unknown): void;
  onMessage(handler: (message: unknown) => void): () => void;
  onExit(handler: (code: number | null) => void): () => void;
  kill(): void;
}

export interface HostForkOptions {
  env: NodeJS.ProcessEnv;
  cwd?: string;
}

export type HostChildFactory = (entry: string, options: HostForkOptions) => HostChild;

export interface RestartPolicy {
  /** 连续失败超过该次数进入 failed；宿主稳定运行后计数归零。 */
  maxRestarts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** 连续运行超过该时长视为稳定，清零失败计数。 */
  stableMs: number;
  readyTimeoutMs: number;
  stopTimeoutMs: number;
}

export interface HostSupervisorLogger {
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}

export interface HostSupervisorOptions {
  entry: string;
  fork: HostChildFactory;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  restart?: Partial<RestartPolicy>;
  logger?: HostSupervisorLogger;
  onState?: (snapshot: HostSupervisorSnapshot) => void;
}

const DEFAULT_POLICY: RestartPolicy = {
  maxRestarts: 5,
  baseDelayMs: 500,
  maxDelayMs: 8_000,
  stableMs: 30_000,
  readyTimeoutMs: 20_000,
  stopTimeoutMs: 5_000,
};

interface Launch {
  child: HostChild;
  offMessage: () => void;
  offExit: () => void;
  readyTimer?: ReturnType<typeof setTimeout>;
  /** ready 或启动失败后为 true；监听器保留用于崩溃检测。 */
  settled: boolean;
}

interface ReadyGate {
  promise: Promise<HostEndpoint>;
  resolve: (endpoint: HostEndpoint) => void;
  reject: (error: Error) => void;
}

export class HostSupervisor {
  private readonly policy: RestartPolicy;
  private readonly env: NodeJS.ProcessEnv;
  private state: HostSupervisorState = 'stopped';
  private endpoint: HostEndpoint | undefined;
  private pid: number | undefined;
  private restarts = 0;
  private failures = 0;
  private readyAt = 0;
  private lastError: string | undefined;
  private launch: Launch | undefined;
  private restartTimer: ReturnType<typeof setTimeout> | undefined;
  private gate: ReadyGate | undefined;
  private stopPromise: Promise<void> | undefined;
  private stopWaiter: (() => void) | undefined;

  constructor(private readonly options: HostSupervisorOptions) {
    this.policy = { ...DEFAULT_POLICY, ...options.restart };
    this.env = options.env ?? {};
  }

  snapshot(): HostSupervisorSnapshot {
    return {
      state: this.state,
      restarts: this.restarts,
      ...(this.endpoint ? { endpoint: { ...this.endpoint } } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(this.pid !== undefined ? { pid: this.pid } : {}),
    };
  }

  /** 启动并等待首个 ready；期间的重启不会让调用方失败，进入 failed 才拒绝。 */
  start(): Promise<HostEndpoint> {
    if (this.state === 'ready' && this.endpoint) return Promise.resolve(this.endpoint);
    if (this.state === 'starting' || this.state === 'restarting') return this.whenReady();
    if (this.state === 'stopping') return Promise.reject(new Error('宿主正在停止'));

    this.failures = 0;
    this.restarts = 0;
    this.lastError = undefined;
    this.endpoint = undefined;
    this.createGate();
    this.setState('starting');
    this.launchHost();
    return this.gate?.promise ?? Promise.reject(new Error('宿主启动状态异常'));
  }

  whenReady(): Promise<HostEndpoint> {
    if (this.state === 'ready' && this.endpoint) return Promise.resolve(this.endpoint);
    if (this.state === 'stopped' || this.state === 'stopping') {
      return Promise.reject(new Error('宿主未启动'));
    }
    if (!this.gate) this.createGate();
    return this.gate?.promise ?? Promise.reject(new Error('宿主启动状态异常'));
  }

  /** 优雅停止：发送 shutdown，超时后强制终止；期间不触发重启。 */
  stop(): Promise<void> {
    if (!this.stopPromise) {
      this.stopPromise = this.doStop().finally(() => {
        this.stopPromise = undefined;
      });
    }
    return this.stopPromise;
  }

  private async doStop(): Promise<void> {
    if (this.state === 'stopped') return;
    this.setState('stopping');
    this.clearRestartTimer();
    this.rejectGate(new Error('宿主已停止'));
    this.endpoint = undefined;
    const launch = this.launch;
    if (!launch) {
      this.setState('stopped');
      return;
    }
    launch.offMessage();
    launch.offMessage = () => undefined;
    if (launch.readyTimer !== undefined) clearTimeout(launch.readyTimer);

    const exited = new Promise<void>((resolve) => {
      this.stopWaiter = resolve;
    });
    const killTimer = setTimeout(() => {
      try {
        launch.child.kill();
      } catch {
        // 进程可能已经退出。
      }
    }, this.policy.stopTimeoutMs);
    const hardTimer = setTimeout(() => {
      this.abandonLaunch(launch, '宿主未在停止超时内退出');
    }, this.policy.stopTimeoutMs * 2 + 1_000);

    try {
      launch.child.postMessage({ type: 'shutdown' } satisfies ParentMessage);
    } catch {
      // 通道已关闭时直接等待退出。
    }
    await exited;
    clearTimeout(killTimer);
    clearTimeout(hardTimer);
  }

  private launchHost(): void {
    let child: HostChild;
    try {
      child = this.options.fork(this.options.entry, {
        env: this.env,
        ...(this.options.cwd ? { cwd: this.options.cwd } : {}),
      });
    } catch (err) {
      this.recordFailure(`宿主进程创建失败：${errorMessage(err)}`);
      return;
    }

    const launch: Launch = { child, offMessage: () => undefined, offExit: () => undefined, settled: false };
    this.launch = launch;
    this.pid = child.pid;
    launch.offMessage = child.onMessage((message) => this.onChildMessage(launch, message));
    launch.offExit = child.onExit((code) => this.onChildExit(launch, code));
    launch.readyTimer = setTimeout(() => {
      if (launch.settled || this.launch !== launch) return;
      this.failLaunch(launch, `宿主在 ${this.policy.readyTimeoutMs}ms 内未就绪`);
    }, this.policy.readyTimeoutMs);
  }

  private onChildMessage(launch: Launch, value: unknown): void {
    if (this.launch !== launch) return;
    if (!isHostMessage(value)) {
      this.options.logger?.warn('宿主返回了非法 IPC 消息', { value });
      return;
    }
    const message: HostMessage = value;
    if (message.type === 'error') {
      this.lastError = message.message;
      if (launch.settled) {
        this.options.logger?.error('宿主报告运行期错误，准备重启', { error: message.message });
        try {
          launch.child.kill();
        } catch {
          // 退出事件负责后续重启。
        }
        return;
      }
      this.failLaunch(launch, message.message);
      return;
    }
    if (launch.settled) return;
    if (!isLoopbackEndpoint(message.endpoint)) {
      this.failLaunch(launch, `宿主返回了非本机 endpoint：${message.endpoint.url}`);
      return;
    }
    this.settleReady(launch, message.endpoint);
  }

  private settleReady(launch: Launch, endpoint: HostEndpoint): void {
    launch.settled = true;
    if (launch.readyTimer !== undefined) clearTimeout(launch.readyTimer);
    launch.readyTimer = undefined;
    this.endpoint = endpoint;
    this.pid = endpoint.pid;
    this.readyAt = Date.now();
    this.lastError = undefined;
    this.setState('ready');
    this.options.logger?.info('宿主已就绪', { url: endpoint.url, pid: endpoint.pid });
    this.gate?.resolve(endpoint);
    this.gate = undefined;
  }

  private failLaunch(launch: Launch, reason: string): void {
    if (launch.settled || this.launch !== launch) return;
    launch.settled = true;
    this.detachLaunch(launch);
    this.launch = undefined;
    this.pid = undefined;
    try {
      launch.child.kill();
    } catch {
      // 已退出。
    }
    this.recordFailure(reason);
  }

  private onChildExit(launch: Launch, code: number | null): void {
    if (this.launch !== launch) return;
    const wasReady = launch.settled;
    this.detachLaunch(launch);
    this.launch = undefined;
    this.pid = undefined;

    if (this.state === 'stopping') {
      this.finishStop();
      return;
    }
    if (this.state === 'stopped' || this.state === 'failed') return;

    this.endpoint = undefined;
    if (wasReady && Date.now() - this.readyAt >= this.policy.stableMs) this.failures = 0;
    this.recordFailure(`宿主进程退出（code=${String(code)}）`);
  }

  private recordFailure(reason: string): void {
    this.lastError = reason;
    this.failures += 1;
    if (this.failures > this.policy.maxRestarts) {
      this.setState('failed');
      this.options.logger?.error('宿主连续失败，停止重启', { attempts: this.failures, error: reason });
      this.rejectGate(new Error(reason));
      return;
    }
    const delay = Math.min(
      this.policy.baseDelayMs * 2 ** (this.failures - 1),
      this.policy.maxDelayMs,
    );
    this.restarts += 1;
    this.setState('restarting');
    this.options.logger?.warn('宿主重启中', { attempt: this.failures, delayMs: delay, error: reason });
    this.clearRestartTimer();
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      if (this.state !== 'restarting') return;
      this.setState('starting');
      this.launchHost();
    }, delay);
  }

  private abandonLaunch(launch: Launch, reason: string): void {
    if (this.launch !== launch) return;
    this.detachLaunch(launch);
    this.launch = undefined;
    this.pid = undefined;
    this.lastError = reason;
    this.options.logger?.error('放弃无响应的宿主进程', { error: reason });
    try {
      launch.child.kill();
    } catch {
      // 已退出。
    }
    this.finishStop();
  }

  private finishStop(): void {
    this.endpoint = undefined;
    this.setState('stopped');
    const waiter = this.stopWaiter;
    this.stopWaiter = undefined;
    waiter?.();
  }

  private detachLaunch(launch: Launch): void {
    if (launch.readyTimer !== undefined) clearTimeout(launch.readyTimer);
    launch.readyTimer = undefined;
    launch.offMessage();
    launch.offExit();
    launch.offMessage = () => undefined;
    launch.offExit = () => undefined;
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== undefined) {
      clearTimeout(this.restartTimer);
      this.restartTimer = undefined;
    }
  }

  private createGate(): void {
    let resolve!: (endpoint: HostEndpoint) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<HostEndpoint>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // start() 的调用方可能不等待；避免未处理拒绝。
    promise.catch(() => undefined);
    this.gate = { promise, resolve, reject };
  }

  private rejectGate(error: Error): void {
    const gate = this.gate;
    this.gate = undefined;
    gate?.reject(error);
  }

  private setState(next: HostSupervisorState): void {
    this.state = next;
    this.options.onState?.(this.snapshot());
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
