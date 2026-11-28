/** 单个客户端连接的状态机：initialize 必须先于其它方法，admin 能力按连接保存。 */

import type { Host } from '@once/host';
import {
  JsonRpcErrorCode,
  ProtocolError,
  failure,
  isRecord,
  parseJsonRpc,
  success,
  toProtocolError,
  type JsonRpcFailure,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcResponse,
} from './jsonrpc.js';
import {
  capabilitySnapshot,
  dispatchMethod,
  mapHostError,
  pluginStatuses,
} from './methods.js';
import type { InitializeResult } from './types.js';

export interface ServerIdentity {
  name: string;
  version: string;
  protocolVersion: number;
}

export class ProtocolConnection {
  private initialized = false;
  private capabilities: ReadonlySet<string> = new Set();

  constructor(
    private readonly host: Host,
    private readonly server: ServerIdentity,
  ) {}

  get isInitialized(): boolean {
    return this.initialized;
  }

  hasCapability(name: string): boolean {
    return this.capabilities.has(name);
  }

  /** 处理一个 JSON-RPC 请求；通知返回 undefined。 */
  async handle(input: unknown): Promise<JsonRpcResponse | undefined> {
    let message: JsonRpcMessage;
    try {
      message = parseJsonRpc(input);
    } catch (err) {
      return failure(null, errorObject(toProtocolError(err)));
    }
    if (!('id' in message)) return undefined;

    const id: JsonRpcId = message.id;
    try {
      if (message.method === 'initialize') {
        return success(id, this.initialize(message.params));
      }
      if (!this.initialized) {
        throw new ProtocolError(
          JsonRpcErrorCode.notInitialized,
          'initialize 必须是第一个调用',
          { code: 'not_initialized' },
        );
      }
      const result = await dispatchMethod(this.host, message.method, message.params, {
        capabilities: this.capabilities,
      });
      return success(id, result);
    } catch (err) {
      return failure(id, errorObject(mapHostError(err)));
    }
  }

  private initialize(params: unknown): InitializeResult {
    if (this.initialized) {
      throw new ProtocolError(
        JsonRpcErrorCode.alreadyInitialized,
        '连接已经 initialize',
        { code: 'already_initialized' },
      );
    }
    if (!isRecord(params)) {
      throw new ProtocolError(JsonRpcErrorCode.invalidParams, 'initialize.params 必须是对象');
    }
    const version = params['protocolVersion'];
    if (typeof version !== 'number' || !Number.isInteger(version)) {
      throw new ProtocolError(
        JsonRpcErrorCode.invalidParams,
        'initialize.params.protocolVersion 必须是整数',
      );
    }
    if (version !== this.server.protocolVersion) {
      throw new ProtocolError(
        JsonRpcErrorCode.versionMismatch,
        `协议版本不匹配：服务端 ${this.server.protocolVersion}，客户端 ${version}`,
        { expected: this.server.protocolVersion, received: version },
      );
    }

    const capabilities = new Set<string>();
    const client = params['client'];
    if (client !== undefined) {
      if (!isRecord(client)) {
        throw new ProtocolError(
          JsonRpcErrorCode.invalidParams,
          'initialize.params.client 必须是对象',
        );
      }
      const rawCapabilities = client['capabilities'];
      if (rawCapabilities !== undefined) {
        if (
          !Array.isArray(rawCapabilities) ||
          rawCapabilities.some((item) => typeof item !== 'string')
        ) {
          throw new ProtocolError(
            JsonRpcErrorCode.invalidParams,
            'initialize.params.client.capabilities 必须是字符串数组',
          );
        }
        for (const item of rawCapabilities) capabilities.add(item);
      }
    }

    this.initialized = true;
    this.capabilities = capabilities;
    return {
      protocolVersion: this.server.protocolVersion,
      server: { name: this.server.name, version: this.server.version },
      plugins: pluginStatuses(this.host),
      capabilities: capabilitySnapshot(this.host),
    };
  }
}

function errorObject(error: ProtocolError): JsonRpcFailure['error'] {
  return {
    code: error.code,
    message: error.message,
    ...(error.data !== undefined ? { data: error.data } : {}),
  };
}
