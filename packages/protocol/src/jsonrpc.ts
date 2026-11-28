/** JSON-RPC 2.0 信封、错误码与解析。传输层只负责收发字符串/对象。 */

export const JSONRPC_VERSION = '2.0';

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcSuccess {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export const JsonRpcErrorCode = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  notInitialized: -32002,
  alreadyInitialized: -32003,
  adminRequired: -32004,
  pluginError: -32010,
  unsupported: -32011,
  versionMismatch: -32012,
  hostError: -32013,
} as const;

export class ProtocolError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
    this.data = data;
  }
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification;

/** 解析并做最小结构校验；非法输入抛 `ProtocolError(invalidRequest)`。 */
export function parseJsonRpc(input: unknown): JsonRpcMessage {
  if (!isRecord(input)) {
    throw new ProtocolError(JsonRpcErrorCode.invalidRequest, '请求必须是 JSON 对象');
  }
  if (input['jsonrpc'] !== JSONRPC_VERSION) {
    throw new ProtocolError(JsonRpcErrorCode.invalidRequest, 'jsonrpc 必须是 "2.0"');
  }
  const method = input['method'];
  if (typeof method !== 'string' || method.length === 0) {
    throw new ProtocolError(JsonRpcErrorCode.invalidRequest, 'method 必须是非空字符串');
  }
  const params = input['params'];
  if (params !== undefined && !isRecord(params) && !Array.isArray(params)) {
    throw new ProtocolError(JsonRpcErrorCode.invalidRequest, 'params 必须是对象或数组');
  }
  if (!('id' in input) || input['id'] === undefined) {
    return { jsonrpc: JSONRPC_VERSION, method, ...(params !== undefined ? { params } : {}) };
  }
  const id = input['id'];
  if (id !== null && typeof id !== 'string' && typeof id !== 'number') {
    throw new ProtocolError(JsonRpcErrorCode.invalidRequest, 'id 必须是字符串、数字或 null');
  }
  return {
    jsonrpc: JSONRPC_VERSION,
    id,
    method,
    ...(params !== undefined ? { params } : {}),
  };
}

export function success(id: JsonRpcId, result: unknown): JsonRpcSuccess {
  return { jsonrpc: JSONRPC_VERSION, id, result };
}

export function failure(id: JsonRpcId, error: JsonRpcErrorObject): JsonRpcFailure {
  return { jsonrpc: JSONRPC_VERSION, id, error };
}

export function notification(method: string, params?: unknown): JsonRpcNotification {
  return { jsonrpc: JSONRPC_VERSION, method, ...(params !== undefined ? { params } : {}) };
}

export function toProtocolError(error: unknown): ProtocolError {
  if (error instanceof ProtocolError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new ProtocolError(JsonRpcErrorCode.internalError, message);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
