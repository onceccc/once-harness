/** Sidecar 协议：stdin/stdout 上的 NDJSON，父进程与子进程共用。 */

import { StringDecoder } from 'node:string_decoder';
import type { ModelInfo, ProviderEvent, ToolAnnotations } from '@once/plugin-sdk';

export const SIDECAR_PROTOCOL_VERSION = 1;

export type Capability = 'tools' | 'providers' | 'commands' | 'hooks' | 'events';

export const ALL_CAPABILITIES: readonly Capability[] = [
  'tools',
  'providers',
  'commands',
  'hooks',
  'events',
];

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: unknown;
  annotations?: ToolAnnotations;
  hasPreview: boolean;
}

export interface ProviderDescriptor {
  id: string;
  models: ModelInfo[];
}

export interface CommandDescriptor {
  name: string;
  description: string;
}

export interface HookDescriptor {
  name: string;
  priority?: number;
}

export interface SidecarManifest {
  tools: ToolDescriptor[];
  providers: ProviderDescriptor[];
  commands: CommandDescriptor[];
  hooks: HookDescriptor[];
  subscribed: boolean;
}

export interface SerializedError {
  code: string;
  message: string;
}

export interface ToolCallRequest {
  name: string;
  input: unknown;
  sessionId: string;
  callId: string;
  cwd: string;
}

export interface PreviewRequest {
  name: string;
  input: unknown;
  sessionId: string;
  callId: string;
  cwd: string;
}

export interface ToolCallResult {
  content: string;
  isError?: boolean;
  data?: unknown;
}

export interface CommandCallRequest {
  name: string;
  args: string;
  session: unknown;
}

export interface HookRunRequest {
  name: string;
  index: number;
  payload: unknown;
  sessionId: string;
  turnId?: string;
}

export interface InitMessage {
  t: 'init';
  protocolVersion: number;
  id: string;
  module: string;
  dataDir: string;
  config: Readonly<Record<string, unknown>>;
  capabilities: readonly Capability[];
}

export type ParentMessage =
  | InitMessage
  | { t: 'request'; id: number; method: string; params: unknown }
  | { t: 'provider.start'; streamId: number; providerId: string; request: unknown }
  | { t: 'provider.cancel'; streamId: number }
  | { t: 'event'; event: unknown }
  | { t: 'shutdown' };

export type ChildMessage =
  | { t: 'ready'; manifest: SidecarManifest }
  | { t: 'setup-error'; error: SerializedError }
  | { t: 'response'; id: number; result?: unknown; error?: SerializedError }
  | { t: 'provider.event'; streamId: number; event: ProviderEvent }
  | { t: 'provider.end'; streamId: number }
  | { t: 'provider.error'; streamId: number; error: SerializedError }
  | {
      t: 'emit';
      type: string;
      data: unknown;
      opts?: { durable?: boolean; sessionId?: string };
    };

export function encodeMessage(message: ParentMessage | ChildMessage): string {
  return `${JSON.stringify(message)}\n`;
}

export interface LineReader {
  push(chunk: Buffer | string): void;
  error(): Error | undefined;
}

/** 按行解析 NDJSON；超长行/超长缓冲立即报错，避免无界内存。 */
export function createLineReader(
  maxBytes: number,
  onLine: (line: string) => void,
  onError: (error: Error) => void,
): LineReader {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let failure: Error | undefined;
  const fail = (error: Error): void => {
    if (failure) return;
    failure = error;
    onError(error);
  };
  return {
    push(chunk) {
      if (failure) return;
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      for (;;) {
        const index = buffer.indexOf('\n');
        if (index < 0) break;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (line.length > maxBytes) {
          fail(new Error(`sidecar 消息过大（>${maxBytes} 字节）`));
          return;
        }
        if (line !== '') onLine(line);
      }
      if (buffer.length > maxBytes) fail(new Error(`sidecar 消息过大（>${maxBytes} 字节）`));
    },
    error: () => failure,
  };
}

export function buildManifest(parts: {
  tools: ToolDescriptor[];
  providers: ProviderDescriptor[];
  commands: CommandDescriptor[];
  hooks: HookDescriptor[];
  subscribed: boolean;
}): SidecarManifest {
  return {
    tools: parts.tools,
    providers: parts.providers,
    commands: parts.commands,
    hooks: parts.hooks,
    subscribed: parts.subscribed,
  };
}

