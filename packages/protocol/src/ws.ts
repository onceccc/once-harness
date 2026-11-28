/** WebSocket 守护进程：127.0.0.1 + token + Origin 校验，endpoint 文件与单写者保护。 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Host, Logger } from '@once/host';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import {
  assertEndpointAvailable,
  defaultEndpointPath,
  removeHostEndpoint,
  writeHostEndpoint,
} from './endpoint.js';
import {
  JSONRPC_VERSION,
  JsonRpcErrorCode,
  failure,
  isRecord,
  type JsonRpcNotification,
  type JsonRpcResponse,
} from './jsonrpc.js';
import type { PeerRequestOptions, ProtocolPeer } from './peer.js';
import { createProtocolServer, type ProtocolServer } from './server.js';
import type { ProtocolConnection } from './connection.js';

export interface WsServerOptions {
  host: Host;
  dataDir: string;
  hostname?: string;
  /** 0 表示随机端口（默认）。 */
  port?: number;
  /** 缺省随机生成；写入 endpoint 文件与启动输出。 */
  token?: string;
  allowedOrigins?: readonly string[];
  endpointPath?: string;
  logger?: Logger;
  serverName?: string;
  serverVersion?: string;
  protocolVersion?: number;
}

export interface WsServer {
  readonly url: string;
  readonly token: string;
  readonly port: number;
  readonly endpointPath: string;
  close(): Promise<void>;
}

export async function createWsServer(options: WsServerOptions): Promise<WsServer> {
  const hostname = options.hostname ?? '127.0.0.1';
  const port = options.port ?? 0;
  const token = options.token ?? randomBytes(32).toString('base64url');
  const endpointPath = options.endpointPath ?? defaultEndpointPath(options.dataDir);
  const logger = options.logger;
  const extraOrigins = options.allowedOrigins ?? [];

  await assertEndpointAvailable(endpointPath, token);

  const protocol: ProtocolServer = createProtocolServer(options.host, {
    ...(options.serverName ? { serverName: options.serverName } : {}),
    ...(options.serverVersion ? { serverVersion: options.serverVersion } : {}),
    ...(options.protocolVersion !== undefined
      ? { protocolVersion: options.protocolVersion }
      : {}),
  });

  const wss = new WebSocketServer({
    host: hostname,
    port,
    verifyClient(info, done) {
      if (!originAllowed(info.origin, extraOrigins)) {
        done(false, 403, 'Forbidden origin');
        return;
      }
      if (!tokenMatches(info.req, token)) {
        done(false, 401, 'Unauthorized');
        return;
      }
      done(true);
    },
  });

  try {
    await onceListening(wss);
  } catch (err) {
    protocol.close();
    throw err;
  }

  const address = wss.address();
  const actualPort = typeof address === 'object' && address !== null ? address.port : port;
  const url = `ws://${urlHost(hostname)}:${actualPort}`;
  const connections = new Map<WebSocket, { connection: ProtocolConnection; peer: WsPeer }>();

  wss.on('error', (err) => {
    logger?.error('WebSocket 服务异常', { error: errorMessage(err) });
  });
  wss.on('connection', (socket) => {
    const connection = protocol.createConnection();
    const peer = new WsPeer(socket, logger);
    connection.attachPeer(peer);
    connections.set(socket, { connection, peer });
    socket.on('message', (data) => {
      void handleMessage(socket, peer, connection, data, logger);
    });
    socket.on('close', () => {
      peer.close(new Error('连接已关闭'));
      connection.close();
      connections.delete(socket);
    });
    socket.on('error', (err) => {
      logger?.warn('WebSocket 连接异常', { error: errorMessage(err) });
    });
  });

  const unsubscribe = protocol.subscribeNotifications((message) => {
    for (const { connection } of connections.values()) {
      if (connection.isInitialized) connection.sendNotification(message);
    }
  });

  await writeHostEndpoint(endpointPath, {
    url,
    token,
    pid: process.pid,
    startedAt: Date.now(),
  });

  let closed = false;
  return {
    url,
    token,
    port: actualPort,
    endpointPath,
    async close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      protocol.close();
      for (const [socket, { peer, connection }] of connections) {
        peer.close(new Error('服务已关闭'));
        connection.close();
        socket.terminate();
      }
      connections.clear();
      await closeServer(wss);
      await removeHostEndpoint(endpointPath, token);
    },
  };
}

async function handleMessage(
  socket: WebSocket,
  peer: WsPeer,
  connection: ProtocolConnection,
  data: RawData,
  logger?: Logger,
): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decode(data));
  } catch {
    send(socket, failure(null, {
      code: JsonRpcErrorCode.parseError,
      message: 'JSON 解析失败',
    }));
    return;
  }
  if (peer.handleIncoming(parsed)) return;
  try {
    const response = await connection.handle(parsed);
    if (response) send(socket, response);
  } catch (err) {
    logger?.error('协议处理异常', { error: errorMessage(err) });
    send(socket, failure(null, {
      code: JsonRpcErrorCode.internalError,
      message: '协议处理异常',
    }));
  }
}

interface PendingServerRequest {
  resolve(value: unknown): void;
  reject(error: unknown): void;
  timer?: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
  signal?: AbortSignal;
}

/** 服务端发起的 JSON-RPC 请求（审批）；客户端用同一 id 回包。 */
class WsPeer implements ProtocolPeer {
  private nextId = 0;
  private readonly pending = new Map<string, PendingServerRequest>();

  constructor(
    private readonly socket: WebSocket,
    private readonly logger?: Logger,
  ) {}

  send(message: JsonRpcNotification): void {
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }

  request(method: string, params: unknown, options: PeerRequestOptions = {}): Promise<unknown> {
    if (this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('WebSocket 未连接'));
    }
    const id = `srv-${++this.nextId}`;
    return new Promise<unknown>((resolve, reject) => {
      const entry: PendingServerRequest = { resolve, reject, ...(options.signal ? { signal: options.signal } : {}) };
      this.pending.set(id, entry);
      if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.settle(id, new Error(`服务端请求超时: ${method}`));
        }, options.timeoutMs);
      }
      if (options.signal) {
        entry.onAbort = () => this.settle(id, new Error('服务端请求已取消'));
        if (options.signal.aborted) {
          entry.onAbort();
          return;
        }
        options.signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this.socket.send(JSON.stringify({ jsonrpc: JSONRPC_VERSION, id, method, params }));
    });
  }

  /** 返回 true 表示这是对服务端请求的响应，已消费。 */
  handleIncoming(message: unknown): boolean {
    if (!isRecord(message)) return false;
    const id = message['id'];
    if (typeof id !== 'string' || !this.pending.has(id)) return false;
    if ('method' in message) return false;
    const entry = this.pending.get(id);
    if (!entry) return false;
    this.cleanup(id, entry);
    if (isRecord(message['error'])) {
      const error = message['error'];
      entry.reject(new Error(typeof error['message'] === 'string' ? error['message'] : '客户端返回错误'));
    } else {
      entry.resolve(message['result']);
    }
    return true;
  }

  close(error: unknown): void {
    for (const [id, entry] of this.pending) {
      this.cleanup(id, entry);
      entry.reject(error);
    }
  }

  private settle(id: string, error: unknown): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.cleanup(id, entry);
    entry.reject(error);
  }

  private cleanup(id: string, entry: PendingServerRequest): void {
    this.pending.delete(id);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    if (entry.onAbort && entry.signal) entry.signal.removeEventListener('abort', entry.onAbort);
  }
}

function send(socket: WebSocket, response: JsonRpcResponse): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(response));
}

function decode(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

function tokenMatches(req: IncomingMessage, expected: string): boolean {
  const provided = requestToken(req);
  if (!provided) return false;
  const actual = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  return actual.length === expectedBuffer.length && timingSafeEqual(actual, expectedBuffer);
}

function requestToken(req: IncomingMessage): string | undefined {
  const authorization = req.headers.authorization;
  if (typeof authorization === 'string' && authorization.toLowerCase().startsWith('bearer ')) {
    const value = authorization.slice(7).trim();
    if (value) return value;
  }
  const header = req.headers['x-once-token'];
  if (typeof header === 'string' && header) return header;
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    return url.searchParams.get('token') ?? undefined;
  } catch {
    return undefined;
  }
}

/** 允许无 Origin（Node 客户端）、本机 http(s)、file 与 app://once；其余应显式配置。 */
function originAllowed(origin: string | undefined, extra: readonly string[]): boolean {
  if (!origin) return true;
  if (extra.includes(origin)) return true;
  if (origin === 'null' || origin === 'app://once') return true;
  try {
    const url = new URL(origin);
    if (url.protocol === 'file:') return true;
    if (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      (url.hostname === 'localhost' ||
        url.hostname === '127.0.0.1' ||
        url.hostname === '::1' ||
        url.hostname === '[::1]')
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function urlHost(hostname: string): string {
  return hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
}

function onceListening(server: WebSocketServer): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('listening', onListening);
    server.once('error', onError);
  });
}

function closeServer(server: WebSocketServer): Promise<void> {
  return new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
