/**
 * 会话订阅与审批路由：
 * - 事件只推给订阅了该会话的连接；
 * - session.subscribe 返回快照（含 pendingApproval）并从 seq+1 继续；
 * - approval.request 发给订阅且声明 approval 的连接，首响获胜，其余收到 cancelled。
 */

import type {
  ApprovalHandler,
  ApprovalRequest,
  ApprovalResponse,
  HarnessEvent,
  Host,
  Logger,
  Message,
  SessionHandle,
  UserInput,
} from '@once/host';
import type { ProtocolConnection } from './connection.js';
import { JsonRpcErrorCode, ProtocolError, notification, isRecord } from './jsonrpc.js';

export interface SessionSnapshot {
  messages: readonly Message[];
  status: string;
  seq: number;
  pendingApproval?: ApprovalView;
}

export interface ApprovalView {
  requestId: string;
  turnId: string;
  callId: string;
  tool: unknown;
  input: unknown;
  preview?: unknown;
  risk?: string;
}

export interface SubscribeResult {
  snapshot: SessionSnapshot;
  tools: unknown;
  model: string;
}

export class SessionHub {
  private readonly handles = new Map<string, SessionHandle>();
  private readonly subscribers = new Map<string, Set<ProtocolConnection>>();
  private readonly approvals = new Map<string, PendingApproval>();
  private readonly unsubscribeEvents: () => void;
  private nextApprovalId = 0;

  constructor(
    private readonly host: Host,
    private readonly logger?: Logger,
  ) {
    this.unsubscribeEvents = host.harness.subscribe((event) => this.publish(event));
  }

  /** 安装到 harness.setApprovalHandler。 */
  readonly approve: ApprovalHandler = (request, signal) => this.handleApproval(request, signal);

  close(): void {
    this.unsubscribeEvents();
    for (const pending of this.approvals.values()) {
      pending.finish({ allowed: false, reason: '协议服务已关闭' }, '协议服务已关闭');
    }
    this.approvals.clear();
    this.subscribers.clear();
  }

  async createSession(options: { cwd?: string; model?: string }): Promise<{ sessionId: string }> {
    const input = {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.model ? { model: options.model } : {}),
    };
    const handle = await this.host.createSession(
      Object.keys(input).length > 0 ? input : undefined,
    );
    this.handles.set(handle.id, handle);
    return { sessionId: handle.id };
  }

  setModel(sessionId: string, model: string): { model: string } {
    const handle = this.requireSession(sessionId);
    return { model: this.host.harness.setSessionModel(handle.id, model) };
  }

  async resumeSession(sessionId: string): Promise<{
    sessionId: string;
    messages: readonly Message[];
    seq: number;
    model: string;
  }> {
    const handle = await this.host.resumeSession(sessionId);
    this.handles.set(handle.id, handle);
    const view = handle.view();
    return {
      sessionId: handle.id,
      messages: view.messages,
      seq: handle.lastSeq(),
      model: view.model,
    };
  }

  listSessions(): Promise<unknown> {
    return this.host.listSessions();
  }

  tools(): unknown {
    return this.host.harness.registry.listTools();
  }

  subscribe(connection: ProtocolConnection, sessionId: string): SubscribeResult {
    const handle = this.requireSession(sessionId);
    const view = handle.view();
    const pending = this.approvals.get(sessionId);
    const result: SubscribeResult = {
      snapshot: {
        messages: view.messages,
        status: view.status,
        seq: handle.lastSeq(),
        ...(pending ? { pendingApproval: pending.view } : {}),
      },
      tools: this.host.harness.registry.listTools(),
      model: view.model,
    };

    const set = this.subscribers.get(sessionId) ?? new Set<ProtocolConnection>();
    set.add(connection);
    this.subscribers.set(sessionId, set);
    if (pending && connection.hasCapability('approval')) pending.addPeer(connection);
    return result;
  }

  unsubscribe(connection: ProtocolConnection, sessionId: string): void {
    const set = this.subscribers.get(sessionId);
    if (set) {
      set.delete(connection);
      if (set.size === 0) this.subscribers.delete(sessionId);
    }
    const pending = this.approvals.get(sessionId);
    if (pending) {
      pending.removePeer(connection);
      if (pending.settledState) this.approvals.delete(sessionId);
    }
  }

  removeConnection(connection: ProtocolConnection): void {
    for (const [sessionId, set] of this.subscribers) {
      set.delete(connection);
      if (set.size === 0) this.subscribers.delete(sessionId);
    }
    for (const [sessionId, pending] of this.approvals) {
      pending.removePeer(connection);
      if (pending.settledState) this.approvals.delete(sessionId);
    }
  }

  async submitTurn(sessionId: string, input: UserInput): Promise<{ turnId: string }> {
    const handle = this.requireSession(sessionId);
    return new Promise<{ turnId: string }>((resolve, reject) => {
      const off = this.host.harness.subscribe((event) => {
        if (event.type === 'turn.started' && event.sessionId === sessionId) {
          off();
          resolve({ turnId: event.turnId });
        }
      });
      const running = handle.run(input);
      running.then(
        () => off(),
        (err: unknown) => {
          off();
          reject(err);
        },
      );
    });
  }

  cancelTurn(turnId: string): boolean {
    return this.host.harness.cancelTurn(turnId);
  }

  invokeCommand(
    sessionId: string,
    name: string,
    args: string,
  ): Promise<{ content?: string; submit?: string }> {
    return this.host.harness.invokeCommand(sessionId, name, args);
  }

  private publish(event: HarnessEvent): void {
    if (!event.sessionId) return;
    const set = this.subscribers.get(event.sessionId);
    if (!set || set.size === 0) return;
    const message = notification('event', event);
    for (const connection of [...set]) {
      if (connection.isInitialized) connection.sendNotification(message);
    }
  }

  private requireSession(sessionId: string): SessionHandle {
    const handle = this.handles.get(sessionId);
    if (!handle) {
      throw new ProtocolError(
        JsonRpcErrorCode.invalidParams,
        `未知会话: ${sessionId}（先 session.create 或 session.resume）`,
        { code: 'unknown_session' },
      );
    }
    return handle;
  }

  private async handleApproval(
    request: ApprovalRequest,
    signal: AbortSignal,
  ): Promise<ApprovalResponse> {
    const subscribers = this.subscribers.get(request.sessionId) ?? new Set<ProtocolConnection>();
    const eligible = [...subscribers].filter(
      (connection) => connection.isInitialized && connection.hasCapability('approval'),
    );
    if (eligible.length === 0) {
      return { allowed: false, reason: '没有可用的审批客户端' };
    }

    const existing = this.approvals.get(request.sessionId);
    existing?.finish({ allowed: false, reason: '被新的审批请求替换' }, '被新的审批请求替换');

    const pending = new PendingApproval(
      request,
      `approval-${++this.nextApprovalId}`,
      eligible,
      signal,
      this.host.harness.limits.approvalTimeoutMs,
      this.logger,
    );
    this.approvals.set(request.sessionId, pending);
    try {
      return await pending.promise;
    } finally {
      if (this.approvals.get(request.sessionId) === pending) {
        this.approvals.delete(request.sessionId);
      }
    }
  }
}

class PendingApproval {
  readonly promise: Promise<ApprovalResponse>;
  readonly view: ApprovalView;
  private settled = false;
  private resolvePromise: (response: ApprovalResponse) => void = () => undefined;
  private readonly peers = new Set<ProtocolConnection>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly onAbort: () => void;

  constructor(
    private readonly request: ApprovalRequest,
    readonly requestId: string,
    initialPeers: readonly ProtocolConnection[],
    private readonly signal: AbortSignal,
    timeoutMs: number,
    private readonly logger?: Logger,
  ) {
    this.view = {
      requestId,
      turnId: request.turnId,
      callId: request.callId,
      tool: request.tool,
      input: request.input,
      ...(request.preview ? { preview: request.preview } : {}),
      ...(request.risk ? { risk: request.risk } : {}),
    };
    this.promise = new Promise<ApprovalResponse>((resolve) => {
      this.resolvePromise = resolve;
    });
    this.onAbort = () => this.finish({ allowed: false, reason: '审批随 turn 取消' }, '审批随 turn 取消');
    if (signal.aborted) {
      this.onAbort();
      return;
    }
    signal.addEventListener('abort', this.onAbort, { once: true });
    if (timeoutMs > 0) {
      this.timer = setTimeout(
        () => this.finish({ allowed: false, reason: `审批超时（${timeoutMs}ms）` }, '审批超时'),
        timeoutMs,
      );
    }
    for (const peer of initialPeers) this.addPeer(peer);
  }

  get settledState(): boolean {
    return this.settled;
  }

  addPeer(connection: ProtocolConnection): void {
    if (this.settled || this.peers.has(connection)) return;
    this.peers.add(connection);
    this.send(connection);
  }

  removePeer(connection: ProtocolConnection): void {
    if (this.settled) return;
    this.peers.delete(connection);
    if (this.peers.size === 0) {
      this.finish({ allowed: false, reason: '审批客户端已断开' }, '审批客户端已断开');
    }
  }

  finish(response: ApprovalResponse, reason: string, winner?: ProtocolConnection): void {
    if (this.settled) return;
    this.settled = true;
    this.cleanup();
    for (const peer of this.peers) {
      if (peer === winner) continue;
      peer.sendNotification(
        notification('approval.cancelled', { requestId: this.requestId, reason }),
      );
    }
    this.peers.clear();
    this.resolvePromise(response);
  }

  private send(connection: ProtocolConnection): void {
    connection
      .requestFromClient('approval.request', this.view, { signal: this.signal })
      .then(
        (value) => this.receive(connection, value),
        () => this.removePeer(connection),
      );
  }

  private receive(connection: ProtocolConnection, value: unknown): void {
    if (this.settled) return;
    const approval = parseApproval(value);
    if (!approval) {
      this.logger?.warn('审批客户端返回了非法响应', { requestId: this.requestId });
      this.removePeer(connection);
      return;
    }
    this.finish(approval, '其他客户端已响应', connection);
  }

  private cleanup(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.signal.removeEventListener('abort', this.onAbort);
  }
}

function parseApproval(value: unknown): ApprovalResponse | undefined {
  if (!isRecord(value) || typeof value['allowed'] !== 'boolean') return undefined;
  const scope = value['scope'];
  const reason = value['reason'];
  return {
    allowed: value['allowed'],
    ...(scope === 'once' || scope === 'session' ? { scope } : {}),
    ...(typeof reason === 'string' ? { reason } : {}),
  };
}
