#!/usr/bin/env node
/** once CLI 入口：内嵌宿主 + 内存发行版（M0）。 */

import { createInterface } from 'node:readline/promises';
import { createHost, type Host, type SessionHandle } from '@once/host';
import { createMemoryDistribution, MOCK_MODEL_ID, MOCK_PROVIDER_ID } from '@once/host/demo';
import { createTerminalApprover, type Prompter } from './approval.js';
import { HELP_TEXT, UsageError, parseArgs, type CliCommand } from './args.js';
import { createRenderer } from './renderer.js';

const DEFAULT_MODEL = `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`;
const VERSION = '0.0.0 (M0)';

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

  const model = command.model ?? DEFAULT_MODEL;
  const policyMode = command.yes ? 'allow' : 'ask';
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
    host = await createHost({
      config: {
        model,
        ...(command.cwd ? { cwd: command.cwd } : {}),
        ...(command.yes
          ? { pluginsConfig: { '@once/plugin-demo-policy': { mode: 'allow' } } }
          : {}),
      },
      configFiles: false,
      plugins: createMemoryDistribution({ policyMode }),
      approve: createTerminalApprover({ prompter }),
      onEvent: (event) => renderer.onEvent(event),
    });

    session = await host.createSession();

    if (command.kind === 'run') {
      const result = await session.run(command.task);
      process.exitCode = result.reason === 'stop' ? 0 : result.reason === 'aborted' ? 130 : 1;
      return;
    }

    process.stdout.write(
      `once chat（M0 演示，模型 ${model}）。输入 exit 退出；Ctrl+C 取消当前 turn。\n`,
    );
    for (;;) {
      let line: string;
      try {
        line = await prompter.question('› ');
      } catch {
        break;
      }
      const text = line.trim();
      if (text === 'exit' || text === 'quit') break;
      if (text === '') continue;
      await session.run(text);
    }
  } finally {
    await shutdown();
  }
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
