/**
 * 桌面 main ↔ utilityProcess 宿主 的内部 IPC 信封。
 * 这不是对外协议：渲染层只走 WebSocket，Electron IPC 只承载启动与监管信息。
 */

import type {
  CapabilitySnapshot,
  HostEndpoint,
  PluginStatus,
} from '@once/protocol';

export const HOST_IPC_VERSION = 1;

export interface HostReadyMessage {
  type: 'ready';
  ipcVersion: number;
  endpoint: HostEndpoint;
  plugins: PluginStatus[];
  capabilities: CapabilitySnapshot;
  protocolVersion: number;
}

export interface HostErrorMessage {
  type: 'error';
  ipcVersion: number;
  message: string;
}

export type HostMessage = HostReadyMessage | HostErrorMessage;

export interface HostShutdownMessage {
  type: 'shutdown';
}

export interface HostPingMessage {
  type: 'ping';
}

export type ParentMessage = HostShutdownMessage | HostPingMessage;

export function isHostMessage(value: unknown): value is HostMessage {
  if (!isRecord(value)) return false;
  if (value['ipcVersion'] !== HOST_IPC_VERSION) return false;
  const type = value['type'];
  if (type === 'error') return typeof value['message'] === 'string';
  if (type !== 'ready') return false;
  return (
    isEndpoint(value['endpoint']) &&
    Array.isArray(value['plugins']) &&
    isCapabilities(value['capabilities']) &&
    typeof value['protocolVersion'] === 'number'
  );
}

export function isParentMessage(value: unknown): value is ParentMessage {
  if (!isRecord(value)) return false;
  return value['type'] === 'shutdown' || value['type'] === 'ping';
}

/** 只接受本机回环 WebSocket，避免宿主被诱导连接外部地址。 */
export function isLoopbackEndpoint(value: unknown): boolean {
  if (!isEndpoint(value)) return false;
  try {
    const url = new URL(value.url);
    if (url.protocol !== 'ws:') return false;
    return (
      url.hostname === '127.0.0.1' ||
      url.hostname === 'localhost' ||
      url.hostname === '[::1]' ||
      url.hostname === '::1'
    );
  } catch {
    return false;
  }
}

function isEndpoint(value: unknown): value is HostEndpoint {
  if (!isRecord(value)) return false;
  return (
    value['url'] !== undefined &&
    typeof value['url'] === 'string' &&
    typeof value['token'] === 'string' &&
    value['token'].length > 0 &&
    typeof value['pid'] === 'number' &&
    Number.isInteger(value['pid']) &&
    typeof value['startedAt'] === 'number'
  );
}

function isCapabilities(value: unknown): value is CapabilitySnapshot {
  if (!isRecord(value)) return false;
  return (
    isStringArray(value['tools']) &&
    isStringArray(value['providers']) &&
    isStringArray(value['commands'])
  );
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
