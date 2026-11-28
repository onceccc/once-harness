/** 传输无关的客户端对端：发送通知、发起服务端请求（审批）。 */

import type { JsonRpcNotification } from './jsonrpc.js';

export interface PeerRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ProtocolPeer {
  send(message: JsonRpcNotification): void;
  request(method: string, params: unknown, options?: PeerRequestOptions): Promise<unknown>;
}
