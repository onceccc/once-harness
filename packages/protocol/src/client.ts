/** WebSocket 协议客户端：连接、initialize、请求/响应匹配与通知订阅。 */

import { WebSocket } from 'ws';
import {
  JSONRPC_VERSION,
  type JsonRpcErrorObject,
  type JsonRpcNotification,
  type JsonRpcResponse,
} from './jsonrpc.js';
import type { ClientInfo, InitializeResult } from './types.js';

export interface ProtocolClientOptions {
  token?: string;
  client?: ClientInfo;
  protocolVersion?: number;
  timeoutMs?: number;
  /** 显式 Origin；浏览器/测试用。 */
  origin?: string;
}

export interface ServerRequest {
  id: string | number;
  method: string;
  params?: unknown;
}

export type ServerRequestHandler = (
  request: ServerRequest,
) => unknown | Promise<unknown>;

export class ProtocolClientError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(error: JsonRpcErrorObject) {
    super(error.message);
    this.name = 'ProtocolClientError';
    this.code = error.code;
    this.data = error.data;
  }
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: unknown): void;
  timer: ReturnType<typeof setTimeout>;
}

export class ProtocolClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly notificationHandlers = new Set<(message: JsonRpcNotification) => void>();
  private readonly requestHandlers = new Set<ServerRequestHandler>();
  private result: InitializeResult | undefined;
  private closed = false;

  private constructor(
    private readonly socket: WebSocket,
    private readonly protocolVersion: number,
    private readonly timeoutMs: number,
  ) {
    socket.on('message', (data) => this.receive(data));
    socket.on('close', () => this.failAll(new Error('连接已关闭')));
    socket.on('error', (err) => this.failAll(err));
  }

  static connect(url: string, options: ProtocolClientOptions = {}): Promise<ProtocolClient> {
    const headers: Record<string, string> = {};
    if (options.token) headers['authorization'] = `Bearer ${options.token}`;
    if (options.origin) headers['origin'] = options.origin;
    const socket = new WebSocket(url, { headers });
    const timeoutMs = options.timeoutMs ?? 30_000;
    const client = new ProtocolClient(socket, options.protocolVersion ?? 1, timeoutMs);

    return new Promise<ProtocolClient>((resolve, reject) => {
      let settled = false;
      const settle = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.off('open', onOpen);
        socket.off('error', onError);
        socket.off('close', onClose);
      };
      const onOpen = (): void => {
        settle();
        void client.initialize(options.client).then(
          () => resolve(client),
          (err: unknown) => {
            void client.close();
            reject(err);
          },
        );
      };
      const onError = (err: Error): void => {
        settle();
        reject(err);
      };
      const onClose = (): void => {
        settle();
        reject(new Error('连接在 initialize 前关闭'));
      };
      const timer = setTimeout(() => {
        settle();
        socket.terminate();
        reject(new Error(`连接超时（${timeoutMs}ms）`));
      }, timeoutMs);
      socket.once('open', onOpen);
      socket.once('error', onError);
      socket.once('close', onClose);
    });
  }

  /** connect 完成后的 initialize 结果。 */
  get initialized(): InitializeResult | undefined {
    return this.result;
  }

  async initialize(client?: ClientInfo): Promise<InitializeResult> {
    const result = await this.request<InitializeResult>('initialize', {
      protocolVersion: this.protocolVersion,
      ...(client ? { client } : {}),
    });
    this.result = result;
    return result;
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.closed || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('连接未就绪'));
    }
    const id = this.nextId++;
    const message = {
      jsonrpc: JSONRPC_VERSION,
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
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
      this.socket.send(JSON.stringify(message));
    });
  }

  onNotification(handler: (message: JsonRpcNotification) => void): () => void {
    this.notificationHandlers.add(handler);
    return () => this.notificationHandlers.delete(handler);
  }

  /** 响应服务端请求（如 approval.request）；第一个 handler 负责回包。 */
  onRequest(handler: ServerRequestHandler): () => void {
    this.requestHandlers.add(handler);
    return () => this.requestHandlers.delete(handler);
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    this.failAll(new Error('客户端已关闭'));
    return new Promise<void>((resolve) => {
      if (this.socket.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      if (this.socket.readyState !== WebSocket.OPEN) {
        this.socket.terminate();
        resolve();
        return;
      }
      this.socket.once('close', () => resolve());
      this.socket.close();
    });
  }

  private receive(data: unknown): void {
    let message: unknown;
    try {
      message = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch {
      return;
    }
    if (typeof message !== 'object' || message === null) return;
    const record = message as Record<string, unknown>;
    const id = record['id'];
    if (typeof id === 'number' && ('result' in record || 'error' in record)) {
      this.settle(id, record as unknown as JsonRpcResponse);
      return;
    }
    const method = record['method'];
    if (typeof method === 'string' && id === undefined) {
      const notification = message as JsonRpcNotification;
      for (const handler of [...this.notificationHandlers]) {
        try {
          handler(notification);
        } catch {
          // 通知消费者异常不能中断连接。
        }
      }
      return;
    }
    if (typeof method === 'string' && (typeof id === 'string' || typeof id === 'number')) {
      void this.handleServerRequest({ id, method, params: record['params'] });
    }
  }

  private async handleServerRequest(request: ServerRequest): Promise<void> {
    const handler = [...this.requestHandlers][0];
    if (!handler) {
      this.sendMessage({
        jsonrpc: JSONRPC_VERSION,
        id: request.id,
        error: { code: -32601, message: `客户端不支持 ${request.method}` },
      });
      return;
    }
    try {
      const result = await handler(request);
      this.sendMessage({ jsonrpc: JSONRPC_VERSION, id: request.id, result });
    } catch (err) {
      this.sendMessage({
        jsonrpc: JSONRPC_VERSION,
        id: request.id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  private sendMessage(message: unknown): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private settle(id: number, response: JsonRpcResponse): void {
    if (typeof id !== 'number') return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if ('error' in response) pending.reject(new ProtocolClientError(response.error));
    else pending.resolve(response.result);
  }

  private failAll(error: unknown): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }
}
