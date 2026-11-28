/**
 * MCP Bridge：在 setup 内启动 stdio MCP Server，发现 tools 并注册为普通 Tool。
 * 调用仍经过内核的 schema 校验、权限、审批、超时与审计。
 */

import {
  definePlugin,
  type JsonSchema,
  type PluginContext,
  type Tool,
  type ToolContext,
  type ToolResult,
} from '@once/plugin-sdk';
import { StdioRpc } from './stdio.js';

export const MCP_PLUGIN_ID = '@once/plugin-mcp-bridge';

export interface McpBridgeConfig {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs: number;
}

export default definePlugin({
  id: MCP_PLUGIN_ID,
  async setup(ctx) {
    const config = parseConfig(ctx.config);
    const rpc = new StdioRpc({
      command: config.command,
      args: config.args,
      ...(config.env ? { env: config.env } : {}),
      ...(config.cwd ? { cwd: config.cwd } : {}),
      logger: ctx.logger,
      requestTimeoutMs: config.timeoutMs,
    });
    ctx.onDispose(() => rpc.close());

    await rpc.request(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'once-harness', version: '0.0.0' },
      },
      { timeoutMs: config.timeoutMs },
    );
    rpc.notify('notifications/initialized');

    const listed = await rpc.request<unknown>(
      'tools/list',
      {},
      { timeoutMs: config.timeoutMs },
    );
    const tools = isRecord(listed) && Array.isArray(listed['tools']) ? listed['tools'] : undefined;
    if (!tools) throw new Error('MCP tools/list 返回格式非法');

    for (const raw of tools) {
      const tool = toTool(raw, rpc, config, ctx);
      if (tool) ctx.registerTool(tool);
    }
  },
});

export function parseConfig(raw: Readonly<Record<string, unknown>>): McpBridgeConfig {
  const command = raw['command'];
  if (typeof command !== 'string' || command.length === 0) {
    throw new Error('MCP 配置缺少 command');
  }
  const argsValue = raw['args'];
  if (
    argsValue !== undefined &&
    (!Array.isArray(argsValue) || argsValue.some((item) => typeof item !== 'string'))
  ) {
    throw new Error('MCP 配置 args 必须是字符串数组');
  }
  const envValue = raw['env'];
  const env: Record<string, string> = {};
  if (envValue !== undefined) {
    if (!isRecord(envValue)) throw new Error('MCP 配置 env 必须是对象');
    for (const [key, value] of Object.entries(envValue)) {
      if (typeof value !== 'string') throw new Error(`MCP 配置 env.${key} 必须是字符串`);
      env[key] = value;
    }
  }
  const cwd = raw['cwd'];
  if (cwd !== undefined && typeof cwd !== 'string') {
    throw new Error('MCP 配置 cwd 必须是字符串');
  }
  const timeoutValue = raw['timeoutMs'];
  if (
    timeoutValue !== undefined &&
    (typeof timeoutValue !== 'number' || !Number.isFinite(timeoutValue) || timeoutValue < 0)
  ) {
    throw new Error('MCP 配置 timeoutMs 必须是非负数字');
  }
  return {
    command,
    args: argsValue ? [...(argsValue as string[])] : [],
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(cwd ? { cwd } : {}),
    timeoutMs: timeoutValue ?? 30_000,
  };
}

function toTool(
  raw: unknown,
  rpc: StdioRpc,
  config: McpBridgeConfig,
  ctx: PluginContext,
): Tool | undefined {
  if (!isRecord(raw)) {
    ctx.logger.warn('忽略非法 MCP 工具定义', { tool: raw });
    return undefined;
  }
  const name = raw['name'];
  if (typeof name !== 'string' || name.length === 0) {
    ctx.logger.warn('忽略缺少 name 的 MCP 工具');
    return undefined;
  }
  const description =
    typeof raw['description'] === 'string' && raw['description'].length > 0
      ? raw['description']
      : `MCP 工具 ${name}`;
  const schema = isRecord(raw['inputSchema'])
    ? (raw['inputSchema'] as JsonSchema)
    : ({ type: 'object' } as JsonSchema);
  const annotations = isRecord(raw['annotations']) ? raw['annotations'] : {};
  const readOnly = annotations['readOnlyHint'] === true;
  const destructive = annotations['destructiveHint'] === true;

  return {
    name,
    description,
    inputSchema: schema,
    annotations: {
      readOnly,
      ...(destructive ? { destructive: true } : {}),
      risk: destructive ? 'high' : readOnly ? 'low' : 'medium',
    },
    async execute(input, toolCtx: ToolContext): Promise<ToolResult> {
      const result = await rpc.request(
        'tools/call',
        {
          name,
          arguments: isRecord(input) ? input : {},
        },
        { signal: toolCtx.signal, timeoutMs: config.timeoutMs },
      );
      return toToolResult(result);
    },
  };
}

export function toToolResult(result: unknown): ToolResult {
  if (!isRecord(result)) {
    return { content: stringify(result) };
  }
  const blocks = Array.isArray(result['content']) ? result['content'] : undefined;
  const parts: string[] = [];
  for (const block of blocks ?? []) {
    if (!isRecord(block)) {
      parts.push(stringify(block));
      continue;
    }
    const type = block['type'];
    if (type === 'text' && typeof block['text'] === 'string') {
      parts.push(block['text']);
    } else if (type === 'image' || type === 'audio') {
      parts.push(`[${type}]`);
    } else if (type === 'resource') {
      parts.push(stringify(block['resource']));
    } else {
      parts.push(stringify(block));
    }
  }
  const content = parts.length > 0 ? parts.join('\n') : stringify(result);
  return {
    content,
    ...(result['isError'] === true ? { isError: true } : {}),
  };
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
