/** 协议服务入口：创建连接、推送宿主级 plugins.changed 通知。 */

import type { Host, Logger } from '@once/host';
import { ProtocolConnection, type ServerIdentity } from './connection.js';
import { notification, type JsonRpcNotification } from './jsonrpc.js';
import { SessionHub } from './sessions.js';

export const PROTOCOL_VERSION = 1;
export const SERVER_NAME = 'once-harness';

export interface ProtocolServerOptions {
  serverName?: string;
  serverVersion?: string;
  protocolVersion?: number;
  logger?: Logger;
}

export interface ProtocolServer {
  readonly protocolVersion: number;
  createConnection(): ProtocolConnection;
  /** 订阅服务端通知；M2-04 的传输层负责按连接/能力过滤并写出。 */
  subscribeNotifications(handler: (message: JsonRpcNotification) => void): () => void;
  close(): void;
}

export function createProtocolServer(
  host: Host,
  options: ProtocolServerOptions = {},
): ProtocolServer {
  const identity: ServerIdentity = {
    name: options.serverName ?? SERVER_NAME,
    version: options.serverVersion ?? '0.0.0',
    protocolVersion: options.protocolVersion ?? PROTOCOL_VERSION,
  };
  const hub = new SessionHub(host, options.logger);
  host.harness.setApprovalHandler(hub.approve);
  const notificationHandlers = new Set<(message: JsonRpcNotification) => void>();
  const unsubscribe = host.harness.subscribe((event) => {
    if (event.type !== 'plugins.changed') return;
    const message = notification('plugins.changed', {
      id: event.id,
      state: event.state,
      ...(event.lastError ? { lastError: event.lastError } : {}),
      tools: [...event.tools],
      providers: [...event.providers],
      commands: [...event.commands],
    });
    for (const handler of [...notificationHandlers]) {
      try {
        handler(message);
      } catch {
        // 通知消费者异常不能影响宿主事件总线。
      }
    }
  });

  let closed = false;
  return {
    protocolVersion: identity.protocolVersion,
    createConnection() {
      if (closed) throw new Error('协议服务已关闭');
      return new ProtocolConnection(host, identity, hub);
    },
    subscribeNotifications(handler) {
      notificationHandlers.add(handler);
      return () => notificationHandlers.delete(handler);
    },
    close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      hub.close();
      notificationHandlers.clear();
    },
  };
}
