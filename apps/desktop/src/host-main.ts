/**
 * 桌面宿主入口：运行在 Electron utilityProcess（或 node:child_process）中。
 * 进程内创建 Host + WebSocket，只通过内部 IPC 向 main 报告 endpoint 与状态。
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHost, HOST_VERSION, type Host } from '@once/host';
import { createDemoToolsPlugin, createMockProviderPlugin } from '@once/host/demo';
import {
  PROTOCOL_VERSION,
  capabilitySnapshot,
  createWsServer,
  pluginStatuses,
  type HostEndpoint,
  type WsServer,
} from '@once/protocol';
import {
  HOST_IPC_VERSION,
  isParentMessage,
  type HostErrorMessage,
  type HostReadyMessage,
} from './ipc.js';

const STORE_PLUGIN = '@once/plugin-store-jsonl';
const POLICY_PLUGIN = '@once/plugin-policy-default';

const DEFAULT_PLUGINS = [
  '@once/plugin-provider-anthropic',
  '@once/plugin-provider-openai',
  '@once/plugin-prompt-default',
  '@once/plugin-tools-fs',
  '@once/plugin-tools-shell',
  POLICY_PLUGIN,
  STORE_PLUGIN,
  '@once/plugin-context-budget',
];

interface ParentPortLike {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
}

interface ParentTransport {
  send(message: unknown): void;
  onMessage(handler: (message: unknown) => void): void;
}

const transport = parentTransport();
let host: Host | undefined;
let ws: WsServer | undefined;
let stopping = false;

void main();

async function main(): Promise<void> {
  transport.onMessage((message) => {
    if (isParentMessage(message) && message.type === 'shutdown') void shutdown();
  });
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
  process.on('disconnect', () => void shutdown());

  const dataDir = process.env['ONCE_DESKTOP_DATA_DIR'] ?? join(homedir(), '.once');
  const cwd = process.env['ONCE_DESKTOP_CWD'] || process.cwd();
  // 冒烟固定使用内置 defaults，不能受开发机 ~/.once/config.json 的真实 Provider 影响。
  const smoke = process.env['ONCE_DESKTOP_SMOKE'] === '1';

  try {
    host = await createHost({
      cwd,
      config: { dataDir },
      ...(smoke ? { configFiles: false } : {}),
      defaults: {
        model: 'mock/scripted',
        plugins: DEFAULT_PLUGINS,
        store: STORE_PLUGIN,
        pluginsConfig: { [POLICY_PLUGIN]: { mode: 'ask' } },
      },
      plugins: [createMockProviderPlugin(), createDemoToolsPlugin()],
    });
    ws = await createWsServer({
      host,
      dataDir,
      serverVersion: HOST_VERSION,
    });
    const ready: HostReadyMessage = {
      type: 'ready',
      ipcVersion: HOST_IPC_VERSION,
      endpoint: endpointOf(ws),
      plugins: pluginStatuses(host),
      capabilities: capabilitySnapshot(host),
      protocolVersion: PROTOCOL_VERSION,
    };
    transport.send(ready);
  } catch (err) {
    const error: HostErrorMessage = {
      type: 'error',
      ipcVersion: HOST_IPC_VERSION,
      message: err instanceof Error ? err.message : String(err),
    };
    transport.send(error);
    // 给 IPC 一点发送时间，再关闭可能已部分启动的资源。
    setTimeout(() => void shutdown(), 20);
  }
}

async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  try {
    await ws?.close();
  } catch {
    // 关闭失败也要继续释放宿主与进程。
  }
  try {
    await host?.close();
  } catch {
    // 同上。
  }
  process.exit(0);
}

function endpointOf(server: WsServer): HostEndpoint {
  return {
    url: server.url,
    token: server.token,
    pid: process.pid,
    startedAt: Date.now(),
  };
}

function parentTransport(): ParentTransport {
  const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
  if (parentPort) {
    return {
      send: (message) => parentPort.postMessage(message),
      onMessage: (handler) =>
        parentPort.on('message', (event) => handler(event.data)),
    };
  }
  return {
    send: (message) => {
      process.send?.(message);
    },
    onMessage: (handler) => {
      process.on('message', (message) => handler(message));
    },
  };
}
