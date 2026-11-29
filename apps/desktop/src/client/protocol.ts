/**
 * 渲染层 WebSocket JSON-RPC 客户端。
 * 不依赖 Node 的 @once/protocol 客户端（后者绑定 ws 包），只复用协议语义。
 */

import type { InitializeResult } from './types.js';

export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

export type SocketFactory = (url: string) => SocketLike;

export interface ClientIdentity {
  name: string;
  version?: string;
  capabilities?: string[];
}

export interface ServerRequest {
  id: string | number;
  method: string;
  params?: unknown;
}

export type ServerRequestHandler = (request: ServerRequest) => unknown | Promise<unknown>;

export interface RendererProtocolOptions {
  client?: ClientIdentity;
  protocolVersion?: number;
  socketFactory?: SocketFactory;
  timeoutMs?: number;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class RendererProtocolClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly notificationHandlers = new Set<(message: Record<string, unknown>) => void>();
  private readonly requestHandlers = new Set<ServerRequestHandler>();
  private readonly closeHandlers = new Set<() => void>();
  private result: InitializeResult | undefined;
  private closed = false;
  private closedNotified = false;

  private constructor(
    private readonly socket: SocketLike,
    private readonly protocolVersion: number,
    private readonly timeoutMs: number,
  ) {
    socket.addEventListener('message', this.onMessage);
    socket.addEventListener('close', this.onSocketClose);
  }

  static connect(
    url: string,
    token: string,
    options: RendererProtocolOptions = {},
  ): Promise<RendererProtocolClient> {
    const factory: SocketFactory =
      options.socketFactory ?? ((target) => new WebSocket(target) as unknown as SocketLike);
    const target = appendToken(url, token);
    const socket = factory(target);
    const timeoutMs = options.timeoutMs ?? 30_000;
    const protocolVersion = options.protocolVersion ?? 1;
    const client = new RendererProtocolClient(socket, protocolVersion, timeoutMs);

    return new Promise<RendererProtocolClient>((resolve, reject) => {
      let settled = false;
      const cleanup = (): void => {
        socket.removeEventListener('open', onOpen);
        socket.removeEventListener('error', onError);
        socket.removeEventListener('close', onClose);
        clearTimeout(timer);
      };
      const onOpen = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        client.initialize(options.client).then(
          () => resolve(client),
          (err: unknown) => {
            client.close();
            reject(err instanceof Error ? err : new Error(String(err)));
          },
        );
      };
      const onError = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('WebSocket 连接失败'));
      };
      const onClose = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('连接在 initialize 前关闭'));
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        socket.close();
        reject(new Error(`连接超时（${timeoutMs}ms）`));
      }, timeoutMs);

      socket.addEventListener('open', onOpen);
      socket.addEventListener('error', onError);
      socket.addEventListener('close', onClose);
    });
  }

  get initialized(): InitializeResult | undefined {
    return this.result;
  }

  async initialize(client?: ClientIdentity): Promise<InitializeResult> {
    const result = await this.request<InitializeResult>('initialize', {
      protocolVersion: this.protocolVersion,
      ...(client ? { client } : {}),
    });
    this.result = result;
    return result;
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.closed || this.socket.readyState !== 1) {
      return Promise.reject(new Error('连接未就绪'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`请求超时: ${method}`));
      }, this.timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      this.sendMessage({
        jsonrpc: '2.0',
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      });
    });
  }

  onNotification(handler: (message: Record<string, unknown>) => void): () => void {
    this.notificationHandlers.add(handler);
    return () => this.notificationHandlers.delete(handler);
  }

  /** 响应服务端请求（审批）；第一个 handler 生效。 */
  onRequest(handler: ServerRequestHandler): () => void {
    this.requestHandlers.add(handler);
    return () => this.requestHandlers.delete(handler);
  }

  onClose(handler: () => void): () => void {
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.notifyClose();
    this.failAll(new Error('客户端已关闭'));
    try {
      this.socket.close();
    } catch {
      // 已关闭。
    }
  }

  private readonly onMessage = (event: Event): void => {
    const data = (event as MessageEvent).data;
    let message: unknown;
    try {
      message = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    const id = message['id'];
    if (typeof id === 'number' && ('result' in message || 'error' in message)) {
      this.settle(id, message);
      return;
    }
    const method = message['method'];
    if (typeof method !== 'string') return;
    if (id === undefined) {
      for (const handler of [...this.notificationHandlers]) {
        try {
          handler(message);
        } catch {
          // 通知消费者异常不能中断连接。
        }
      }
      return;
    }
    if (typeof id === 'string' || typeof id === 'number') {
      void this.handleServerRequest({ id, method, params: message['params'] });
    }
  };

  private readonly onSocketClose = (): void => {
    this.notifyClose();
    this.failAll(new Error('连接已关闭'));
  };

  private async handleServerRequest(request: ServerRequest): Promise<void> {
    const handler = [...this.requestHandlers][0];
    if (!handler) {
      this.sendMessage({
        jsonrpc: '2.0',
        id: request.id,
        error: { code: -32601, message: `客户端不支持 ${request.method}` },
      });
      return;
    }
    try {
      const result = await handler(request);
      this.sendMessage({ jsonrpc: '2.0', id: request.id, result });
    } catch (err) {
      this.sendMessage({
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  private settle(id: number, message: Record<string, unknown>): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    if ('error' in message) {
      const error = message['error'];
      entry.reject(new Error(isRecord(error) && typeof error['message'] === 'string' ? error['message'] : '请求失败'));
    } else {
      entry.resolve(message['result']);
    }
  }

  private failAll(error: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }

  private notifyClose(): void {
    if (this.closedNotified) return;
    this.closedNotified = true;
    for (const handler of [...this.closeHandlers]) {
      try {
        handler();
      } catch {
        // 关闭回调异常不能影响其他订阅者。
      }
    }
  }

  private sendMessage(message: unknown): void {
    if (this.socket.readyState === 1) this.socket.send(JSON.stringify(message));
  }
}

function appendToken(url: string, token: string): string {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}token=${encodeURIComponent(token)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
