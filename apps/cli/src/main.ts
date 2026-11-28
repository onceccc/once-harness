#!/usr/bin/env node
/** once CLI：内嵌宿主、默认发行版、会话列表与恢复。 */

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
  createDemoToolsPlugin,
  createMockProviderPlugin,
  MOCK_MODEL_ID,
  MOCK_PROVIDER_ID,
} from '@once/host/demo';
import { createTerminalApprover, type Prompter } from './approval.js';
import { HELP_TEXT, UsageError, parseArgs, type CliCommand, type CommonOptions } from './args.js';
import { createRenderer } from './renderer.js';

const DEFAULT_MODEL = `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`;
const VERSION = '0.0.0 (M1)';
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

  const prompter = createPrompter();
  const renderer = createRenderer();
  let host: Host | undefined;
  let session: SessionHandle | undefined;

  const shutdown = async (): Promise<void> => {
    prompter.close();
    await host?.close();
  };

  process.on('SIGINT', () => {
    if (session?.cancel()) return;
    void shutdown().finally(() => {
      process.exitCode = 130;
      process.exit();
    });
  });

  try {
    host = await createCliHost(command, prompter, renderer.onEvent);

    switch (command.kind) {
      case 'chat': {
        session = await host.createSession({
          ...(command.sessionId ? { id: command.sessionId } : {}),
        });
        await chatLoop(session, prompter);
        break;
      }
      case 'run': {
        session = await host.createSession({
          ...(command.sessionId ? { id: command.sessionId } : {}),
        });
        const result = await session.run(command.task);
        process.exitCode = exitCodeFor(result.reason);
        break;
      }
      case 'session-list': {
        if (!host.hasStore()) {
          process.stderr.write('once: 会话存储不可用（未配置或 store 插件未启用）\n');
          process.exitCode = 1;
          break;
        }
        printSessions(await host.listSessions());
        break;
      }
      case 'session-resume': {
        if (!host.hasStore()) {
          process.stderr.write('once: 会话存储不可用，无法恢复\n');
          process.exitCode = 1;
          break;
        }
        session = await host.resumeSession(command.resumeId);
        printHistory(session.view());
        if (command.task) {
          const result = await session.run(command.task);
          process.exitCode = exitCodeFor(result.reason);
        } else {
          await chatLoop(session, prompter);
        }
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
