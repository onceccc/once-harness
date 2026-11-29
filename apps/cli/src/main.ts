#!/usr/bin/env node
/** once CLI：内嵌宿主、默认发行版、会话列表与恢复。 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  createHost,
  type ContentBlock,
  type Host,
  type HostConfigInput,
  type SessionHandle,
  type SessionSummary,
  type SessionView,
} from '@once/host';
import {
  ProtocolClient,
  createWsServer,
  defaultEndpointPath,
  readHostEndpoint,
  type PluginListResult,
  type PluginStatus,
  type WsServer,
} from '@once/protocol';
import {
  createDemoToolsPlugin,
  createMockProviderPlugin,
  MOCK_MODEL_ID,
  MOCK_PROVIDER_ID,
} from '@once/host/demo';
import { createTerminalApprover, type Prompter } from './approval.js';
import { HELP_TEXT, UsageError, parseArgs, type CliCommand, type CommonOptions } from './args.js';
import { runKeychain } from './keychain.js';
import { createRenderer } from './renderer.js';

const DEFAULT_MODEL = `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`;
const VERSION = '0.0.0 (M4)';
const POLICY_PLUGIN = '@once/plugin-policy-default';
const STORE_PLUGIN = '@once/plugin-store-jsonl';
const DEFAULT_PLUGINS = [
  '@once/plugin-provider-anthropic',
  '@once/plugin-provider-openai',
  '@once/plugin-prompt-default',
  '@once/plugin-tools-fs',
  '@once/plugin-tools-shell',
  POLICY_PLUGIN,
  STORE_PLUGIN,
];

async function main(): Promise<void> {
  let command: CliCommand;
  try {
    command = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`once: ${err.message}\n\n${HELP_TEXT}`);
      process.exitCode = 2;
      return;
    }
    throw err;
  }

  if (command.kind === 'help') {
    process.stdout.write(HELP_TEXT);
    return;
  }
  if (command.kind === 'version') {
    process.stdout.write(`once ${VERSION}\n`);
    return;
  }
  if (command.kind === 'keychain') {
    await runKeychain(command);
    return;
  }

  const prompter = createPrompter();
  const renderer = createRenderer();
  let host: Host | undefined;
  let session: SessionHandle | undefined;
  let wsServer: WsServer | undefined;
  let client: ProtocolClient | undefined;
  let stopServing: (() => void) | undefined;

  const shutdown = async (): Promise<void> => {
    await client?.close();
    client = undefined;
    await wsServer?.close();
    wsServer = undefined;
    await host?.close();
    prompter.close();
  };

  process.on('SIGINT', () => {
    if (stopServing) {
      stopServing();
      return;
    }
    if (session?.cancel()) return;
    void shutdown().finally(() => {
      process.exitCode = 130;
      process.exit();
    });
  });
  process.on('SIGTERM', () => {
    if (stopServing) {
      stopServing();
      return;
    }
    void shutdown().finally(() => process.exit());
  });

  try {
    // attach 只作为协议客户端；plugin 优先复用运行中的宿主，必要时才嵌入式启动。
    if (command.kind !== 'attach' && command.kind !== 'plugin') {
      host = await createCliHost(command, prompter, renderer.onEvent);
    }
    const embedded = (): Host => {
      if (!host) throw new Error('内嵌宿主未启动');
      return host;
    };

    switch (command.kind) {
      case 'chat': {
        session = await embedded().createSession({
          ...(command.sessionId ? { id: command.sessionId } : {}),
        });
        await chatLoop(session, prompter);
        break;
      }
      case 'run': {
        session = await embedded().createSession({
          ...(command.sessionId ? { id: command.sessionId } : {}),
        });
        const result = await session.run(command.task);
        process.exitCode = exitCodeFor(result.reason);
        break;
      }
      case 'session-list': {
        if (!embedded().hasStore()) {
          process.stderr.write('once: 会话存储不可用（未配置或 store 插件未启用）\n');
          process.exitCode = 1;
          break;
        }
        printSessions(await embedded().listSessions());
        break;
      }
      case 'session-resume': {
        if (!embedded().hasStore()) {
          process.stderr.write('once: 会话存储不可用，无法恢复\n');
          process.exitCode = 1;
          break;
        }
        session = await embedded().resumeSession(command.resumeId);
        printHistory(session.view());
        if (command.task) {
          const result = await session.run(command.task);
          process.exitCode = exitCodeFor(result.reason);
        } else {
          await chatLoop(session, prompter);
        }
        break;
      }
      case 'serve': {
        wsServer = await createWsServer({
          host: embedded(),
          dataDir: embedded().config.dataDir,
          ...(command.port !== undefined ? { port: command.port } : {}),
          serverVersion: VERSION,
        });
        process.stdout.write(`once serve listening on ${wsServer.url}\n`);
        process.stdout.write(`token: ${wsServer.token}\n`);
        process.stdout.write(`endpoint: ${wsServer.endpointPath}\n`);
        await new Promise<void>((resolve) => {
          let stopped = false;
          const stop = (): void => {
            if (stopped) return;
            stopped = true;
            stopServing = undefined;
            process.off('SIGTERM', stop);
            resolve();
          };
          stopServing = stop;
          process.once('SIGTERM', stop);
        });
        break;
      }
      case 'attach': {
        const token = command.token ?? (await endpointToken(command));
        if (!token) {
          throw new UsageError(
            'attach 需要 --token，或先在数据目录启动 once serve 以读取 host.json',
          );
        }
        client = await ProtocolClient.connect(command.url, {
          token,
          client: { name: 'once-cli', version: VERSION, capabilities: ['admin'] },
        });
        printAttached(client.initialized);
        client.onNotification((message) => {
          if (message.method !== 'plugins.changed') return;
          const params = message.params as { id?: unknown; state?: unknown } | undefined;
          process.stdout.write(`plugin ${String(params?.id)} -> ${String(params?.state)}\n`);
        });
        process.stdout.write('已连接；Ctrl+C 退出\n');
        await new Promise<void>(() => undefined);
        break;
      }
      case 'plugin': {
        await runPluginCommand(command, prompter, renderer.onEvent);
        break;
      }
    }
  } finally {
    await shutdown();
  }
}

async function createCliHost(
  command: CommonOptions,
  prompter: Prompter,
  onEvent: Parameters<typeof createHost>[0]['onEvent'],
): Promise<Host> {
  const defaults: HostConfigInput = {
    model: DEFAULT_MODEL,
    plugins: DEFAULT_PLUGINS,
    store: STORE_PLUGIN,
    pluginsConfig: { [POLICY_PLUGIN]: { mode: 'ask' } },
  };
  const overrides: HostConfigInput = {
    ...(command.model ? { model: command.model } : {}),
    ...(command.cwd ? { cwd: command.cwd } : {}),
    ...(command.dataDir ? { dataDir: command.dataDir } : {}),
    ...(command.yes ? { pluginsConfig: { [POLICY_PLUGIN]: { mode: 'allow' } } } : {}),
  };

  return createHost({
    defaults,
    config: overrides,
    ...(command.noConfig ? { configFiles: false } : {}),
    plugins: [createMockProviderPlugin(), createDemoToolsPlugin()],
    pluginSpecs: command.plugins,
    approve: createTerminalApprover({ prompter }),
    onEvent,
  });
}

async function chatLoop(session: SessionHandle, prompter: Prompter): Promise<void> {
  process.stdout.write(
    `once chat（会话 ${session.id}，${session.view().model}）。输入 exit 退出；Ctrl+C 取消当前 turn。\n`,
  );
  for (;;) {
    let line: string;
    try {
      line = await prompter.question('› ');
    } catch {
      return;
    }
    const text = line.trim();
    if (text === 'exit' || text === 'quit') return;
    if (text === '') continue;
    await session.run(text);
  }
}

function printSessions(sessions: readonly SessionSummary[]): void {
  if (sessions.length === 0) {
    process.stdout.write('没有会话\n');
    return;
  }
  process.stdout.write('ID\tUPDATED\tMODEL\tCWD\n');
  for (const item of sessions) {
    process.stdout.write(
      `${item.id}\t${new Date(item.updatedAt).toISOString()}\t${item.model}\t${item.cwd}\n`,
    );
  }
}

function printHistory(view: SessionView): void {
  process.stdout.write(`恢复会话 ${view.id}（${view.messages.length} 条消息，${view.status}）\n`);
  const messages = view.messages.slice(-12);
  if (view.messages.length > messages.length) {
    process.stdout.write(`  …（省略 ${view.messages.length - messages.length} 条更早消息）\n`);
  }
  for (const message of messages) {
    process.stdout.write(`  ${message.role}: ${oneLine(describe(message.blocks), 500)}\n`);
  }
}

function describe(blocks: readonly ContentBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === 'text') parts.push(block.text);
    else if (block.type === 'reasoning') continue;
    else if (block.type === 'tool_call') parts.push(`[调用 ${block.name}]`);
    else if (block.type === 'tool_result') {
      parts.push(`[结果${block.isError ? ' 错误' : ''}] ${block.content}`);
    }
  }
  return parts.join(' ').trim() || '(空)';
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s*\n\s*/g, ' ↵ ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
}

type PluginCommand = Extract<CliCommand, { kind: 'plugin' }>;

async function runPluginCommand(
  command: PluginCommand,
  prompter: Prompter,
  onEvent: Parameters<typeof createHost>[0]['onEvent'],
): Promise<void> {
  const endpoint = await readHostEndpoint(defaultEndpointPath(dataDirFor(command))).catch(
    () => undefined,
  );
  if (endpoint) {
    try {
      const client = await ProtocolClient.connect(endpoint.url, {
        token: endpoint.token,
        client: { name: 'once-cli', version: VERSION, capabilities: ['admin'] },
      });
      try {
        await runPluginRemote(client, command);
      } finally {
        await client.close();
      }
      return;
    } catch {
      // 运行中的宿主不可用时退回一次性嵌入式宿主。
    }
  }

  const embedded = await createCliHost(command, prompter, onEvent);
  try {
    await runPluginLocal(embedded, command);
  } finally {
    await embedded.close();
  }
}

async function runPluginRemote(client: ProtocolClient, command: PluginCommand): Promise<void> {
  switch (command.action) {
    case 'list': {
      const result = await client.request<PluginListResult>('plugin.list', {});
      printPlugins(result.plugins);
      return;
    }
    case 'add': {
      const result = await client.request<{ id: string; version: string; state: string }>(
        'plugin.install',
        { spec: requireTarget(command) },
      );
      process.stdout.write(`已安装 ${result.id}@${result.version}（${result.state}）\n`);
      return;
    }
    case 'remove': {
      const target = requireTarget(command);
      await client.request('plugin.remove', { id: target });
      process.stdout.write(`已删除 ${target}\n`);
      return;
    }
    case 'enable':
    case 'disable':
    case 'reload': {
      const result = await client.request<{ plugin: PluginStatus }>(
        `plugin.${command.action}`,
        { id: requireTarget(command), ...(command.force ? { force: true } : {}) },
      );
      printPlugins([result.plugin]);
      return;
    }
  }
}

async function runPluginLocal(host: Host, command: PluginCommand): Promise<void> {
  switch (command.action) {
    case 'list':
      printPlugins(
        host.pluginStates().map((state) => ({
          ...state,
          builtin: host.isBuiltinPlugin(state.id),
        })),
      );
      return;
    case 'add': {
      const result = await host.installPlugin(requireTarget(command));
      process.stdout.write(`已安装 ${result.id}@${result.version}（${result.state.state}）\n`);
      return;
    }
    case 'remove': {
      const target = requireTarget(command);
      await host.removePlugin(target);
      process.stdout.write(`已删除 ${target}\n`);
      return;
    }
    case 'enable': {
      const target = requireTarget(command);
      printPlugins([{ ...(await host.enablePlugin(target)), builtin: host.isBuiltinPlugin(target) }]);
      return;
    }
    case 'disable': {
      const target = requireTarget(command);
      printPlugins([
        {
          ...(await host.disablePlugin(target, command.force ? { force: true } : {})),
          builtin: host.isBuiltinPlugin(target),
        },
      ]);
      return;
    }
    case 'reload': {
      const target = requireTarget(command);
      printPlugins([
        {
          ...(await host.reloadPlugin(target, { force: command.force })),
          builtin: host.isBuiltinPlugin(target),
        },
      ]);
      return;
    }
  }
}

function requireTarget(command: PluginCommand): string {
  if (!command.target) throw new UsageError(`plugin ${command.action} 需要目标`);
  return command.target;
}

function printPlugins(
  plugins: ReadonlyArray<Pick<PluginStatus, 'id' | 'state' | 'lastError' | 'builtin'>>,
): void {
  if (plugins.length === 0) {
    process.stdout.write('没有插件\n');
    return;
  }
  for (const plugin of plugins) {
    process.stdout.write(
      `${plugin.state}\t${plugin.id}${plugin.builtin ? '\tbuiltin' : ''}` +
        `${plugin.lastError ? `\t${plugin.lastError}` : ''}\n`,
    );
  }
}

function dataDirFor(command: { dataDir?: string }): string {
  return command.dataDir ?? join(homedir(), '.once');
}

async function endpointToken(command: { dataDir?: string }): Promise<string | undefined> {
  const endpoint = await readHostEndpoint(defaultEndpointPath(dataDirFor(command))).catch(
    () => undefined,
  );
  return endpoint?.token;
}

function printAttached(result: import('@once/protocol').InitializeResult | undefined): void {
  if (!result) return;
  process.stdout.write(
    `已连接 ${result.server.name} ${result.server.version}（协议 ${result.protocolVersion}）\n`,
  );
  if (result.plugins.length === 0) {
    process.stdout.write('  没有插件\n');
  } else {
    for (const plugin of result.plugins) {
      process.stdout.write(
        `  ${plugin.id}\t${plugin.state}${plugin.lastError ? `\t${plugin.lastError}` : ''}\n`,
      );
    }
  }
  process.stdout.write(`能力：${result.capabilities.tools.length} 工具 / ${result.capabilities.providers.length} Provider / ${result.capabilities.commands.length} 命令\n`);
}

function exitCodeFor(reason: string): number {
  if (reason === 'stop') return 0;
  if (reason === 'aborted') return 130;
  return 1;
}

function createPrompter(): Prompter {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return {
    question: (prompt) => rl.question(prompt),
    close: () => rl.close(),
  };
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`once: ${message}\n`);
  process.exitCode = 1;
});
