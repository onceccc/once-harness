/** 方法分发：initialize 之外的所有协议方法。传输层不关心方法语义。 */

import {
  HostError,
  InstallError,
  PluginLifecycleError,
  type Host,
  type PluginState,
  type UserInput,
} from '@once/host';
import type { ProtocolConnection } from './connection.js';
import { JsonRpcErrorCode, ProtocolError, isRecord } from './jsonrpc.js';
import type { SessionHub } from './sessions.js';
import type { CapabilitySnapshot, PluginActionResult, PluginListResult, PluginStatus } from './types.js';

export interface MethodContext {
  readonly capabilities: ReadonlySet<string>;
  readonly connection: ProtocolConnection;
  readonly hub: SessionHub;
}

export async function dispatchMethod(
  host: Host,
  method: string,
  params: unknown,
  ctx: MethodContext,
): Promise<unknown> {
  switch (method) {
    case 'session.create': {
      const value = paramsObject(params);
      const cwd = optionalString(value['cwd'], 'params.cwd');
      const model = optionalModel(value['model']);
      return ctx.hub.createSession({
        ...(cwd !== undefined ? { cwd } : {}),
        ...(model !== undefined ? { model } : {}),
      });
    }
    case 'session.setModel': {
      const value = paramsObject(params);
      const sessionId = requireString(value, 'sessionId');
      const model = requireString(value, 'model');
      return ctx.hub.setModel(sessionId, model);
    }
    case 'session.resume':
      return ctx.hub.resumeSession(requireString(params, 'sessionId'));
    case 'session.list':
      return { sessions: await ctx.hub.listSessions() };
    case 'session.subscribe':
      return ctx.hub.subscribe(ctx.connection, requireString(params, 'sessionId'));
    case 'session.unsubscribe':
      ctx.hub.unsubscribe(ctx.connection, requireString(params, 'sessionId'));
      return {};
    case 'turn.submit': {
      const value = paramsObject(params);
      const sessionId = requireString(value, 'sessionId');
      const input = parseInput(value['input']);
      return ctx.hub.submitTurn(sessionId, input);
    }
    case 'turn.cancel': {
      const turnId = requireString(params, 'turnId');
      ctx.hub.cancelTurn(turnId);
      return {};
    }
    case 'models.list':
      return {
        providers: host.harness.registry.listProviderModels(),
        defaultModel: host.config.model,
      };
    case 'tools.list': {
      const value = paramsObject(params);
      if (value['sessionId'] !== undefined) {
        optionalString(value['sessionId'], 'params.sessionId');
      }
      return { tools: ctx.hub.tools() };
    }
    case 'command.invoke': {
      const value = paramsObject(params);
      const sessionId = requireString(value, 'sessionId');
      const name = requireString(value, 'name');
      const args = optionalString(value['args'], 'params.args') ?? '';
      return ctx.hub.invokeCommand(sessionId, name, args);
    }
    case 'plugin.list':
      return pluginList(host);
    case 'plugin.enable':
      requireAdmin(method, ctx);
      return pluginAction(host, await host.enablePlugin(requireId(params)));
    case 'plugin.disable': {
      requireAdmin(method, ctx);
      const options = parseDrainOptions(params);
      return pluginAction(host, await host.disablePlugin(requireId(params), options));
    }
    case 'plugin.reload': {
      requireAdmin(method, ctx);
      const options = parseReloadOptions(params);
      return pluginAction(host, await host.reloadPlugin(requireId(params), options));
    }
    case 'plugin.install': {
      requireAdmin(method, ctx);
      const spec = requireString(params, 'spec');
      const installed = await host.installPlugin(spec);
      return {
        id: installed.id,
        version: installed.version,
        state: installed.state.state,
        plugin: toStatus(installed.state, host),
        capabilities: capabilitySnapshot(host),
      };
    }
    case 'plugin.remove': {
      requireAdmin(method, ctx);
      await host.removePlugin(requireId(params));
      return { plugins: pluginStatuses(host), capabilities: capabilitySnapshot(host) };
    }
    case 'config.get':
      requireAdmin(method, ctx);
      return { config: redactSecrets(host.config) };
    case 'config.set': {
      requireAdmin(method, ctx);
      const value = paramsObject(params);
      const key = requireString(value, 'key');
      if (!('value' in value)) {
        throw new ProtocolError(JsonRpcErrorCode.invalidParams, 'params.value 缺失');
      }
      return host.setConfig(key, value['value']);
    }
    default:
      throw new ProtocolError(JsonRpcErrorCode.methodNotFound, `未知方法: ${method}`);
  }
}

export function pluginList(host: Host): PluginListResult {
  return {
    plugins: pluginStatuses(host),
    capabilities: capabilitySnapshot(host),
  };
}

export function pluginStatuses(host: Host): PluginStatus[] {
  return host.pluginStates().map((state) => toStatus(state, host));
}

export function capabilitySnapshot(host: Host): CapabilitySnapshot {
  const snapshot = host.harness.registry.snapshot();
  return {
    tools: snapshot.tools.map((tool) => tool.name),
    providers: [...snapshot.providers],
    commands: [...snapshot.commands],
  };
}

function pluginAction(host: Host, state: PluginState): PluginActionResult {
  return {
    state: state.state,
    plugin: toStatus(state, host),
    capabilities: capabilitySnapshot(host),
  };
}

function toStatus(state: PluginState, host: Host): PluginStatus {
  return {
    id: state.id,
    state: state.state,
    builtin: host.isBuiltinPlugin(state.id),
    ...(state.source ? { source: state.source } : {}),
    ...(state.lastError ? { lastError: state.lastError } : {}),
  };
}

function requireAdmin(method: string, ctx: MethodContext): void {
  if (!ctx.capabilities.has('admin')) {
    throw new ProtocolError(
      JsonRpcErrorCode.adminRequired,
      `方法 ${method} 需要 admin 能力`,
      { code: 'admin_required' },
    );
  }
}

function requireParams(params: unknown): Record<string, unknown> {
  if (!isRecord(params)) {
    throw new ProtocolError(JsonRpcErrorCode.invalidParams, 'params 必须是对象');
  }
  return params;
}

function paramsObject(params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  return requireParams(params);
}

function requireId(params: unknown): string {
  return requireString(params, 'id');
}

function requireString(params: unknown, field: string): string {
  const value = paramsObject(params)[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new ProtocolError(
      JsonRpcErrorCode.invalidParams,
      `params.${field} 必须是非空字符串`,
    );
  }
  return value;
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new ProtocolError(JsonRpcErrorCode.invalidParams, `${name} 必须是字符串`);
  }
  return value;
}

function optionalModel(value: unknown): string | undefined {
  const model = optionalString(value, 'params.model');
  if (model !== undefined && model.length === 0) {
    throw new ProtocolError(JsonRpcErrorCode.invalidParams, 'params.model 必须是非空字符串');
  }
  return model;
}

function parseInput(value: unknown): UserInput {
  if (typeof value === 'string' && value.length > 0) return { text: value };
  if (isRecord(value) && typeof value['text'] === 'string' && value['text'].length > 0) {
    return { text: value['text'] };
  }
  throw new ProtocolError(
    JsonRpcErrorCode.invalidParams,
    'params.input 必须是非空字符串或 { text }',
  );
}

function parseDrainOptions(params: unknown): { mode?: 'wait' | 'abort'; timeoutMs?: number; force?: boolean } {
  const value = requireParams(params);
  const mode = value['mode'];
  if (mode !== undefined && mode !== 'wait' && mode !== 'abort') {
    throw new ProtocolError(JsonRpcErrorCode.invalidParams, 'params.mode 必须是 wait 或 abort');
  }
  const timeoutMs = optionalNonNegative(value['timeoutMs'], 'params.timeoutMs');
  const force = optionalBoolean(value['force'], 'params.force');
  return {
    ...(mode !== undefined ? { mode } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(force !== undefined ? { force } : {}),
  };
}

function parseReloadOptions(params: unknown): { force?: boolean; timeoutMs?: number } {
  const value = requireParams(params);
  const force = optionalBoolean(value['force'], 'params.force');
  const timeoutMs = optionalNonNegative(value['timeoutMs'], 'params.timeoutMs');
  return {
    ...(force !== undefined ? { force } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}

function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new ProtocolError(JsonRpcErrorCode.invalidParams, `${name} 必须是布尔值`);
  }
  return value;
}

function optionalNonNegative(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ProtocolError(JsonRpcErrorCode.invalidParams, `${name} 必须是非负有限数字`);
  }
  return Math.floor(value);
}

/** 按归一化后的完整字段名判断，避免把 maxInputTokens 之类的普通配置误伤。 */
function isSecretKey(key: string): boolean {
  const name = key.toLowerCase().replace(/[-_]/g, '');
  return (
    name === 'token' ||
    name.endsWith('token') ||
    name === 'secret' ||
    name.endsWith('secret') ||
    name === 'password' ||
    name.endsWith('password') ||
    name === 'credential' ||
    name === 'credentials' ||
    name === 'authorization' ||
    name === 'apikey' ||
    name.endsWith('apikey') ||
    name === 'accesskey' ||
    name.endsWith('accesskey') ||
    name === 'privatekey' ||
    name.endsWith('privatekey')
  );
}

/** `config.get` 只返回配置形状：疑似凭据的字段一律替换为 [redacted]。 */
function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = isSecretKey(key) ? '[redacted]' : redactSecrets(item);
    }
    return result;
  }
  return value;
}

export function mapHostError(error: unknown): ProtocolError {
  if (error instanceof ProtocolError) return error;
  if (error instanceof PluginLifecycleError) {
    return new ProtocolError(JsonRpcErrorCode.pluginError, error.message, { code: error.code });
  }
  if (error instanceof HostError) {
    return new ProtocolError(JsonRpcErrorCode.hostError, error.message, { code: error.code });
  }
  if (error instanceof InstallError) {
    return new ProtocolError(JsonRpcErrorCode.hostError, error.message, { code: 'install_error' });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new ProtocolError(JsonRpcErrorCode.internalError, message);
}
