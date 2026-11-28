#!/usr/bin/env node
/**
 * 可选的真实模型端到端验收（不进入 CI，需要 API key）：
 * 读取 → 修改 → 运行测试。会调用外部模型 API，请确认后再运行。
 *
 *   ANTHROPIC_API_KEY=... npm run smoke:real
 *   OPENAI_API_KEY=... npm run smoke:real -- --provider openai
 *   ... -- --model anthropic/claude-opus-5-5
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHost } from '@once/host';
import fsPlugin from '@once/plugin-tools-fs';
import shellPlugin from '@once/plugin-tools-shell';
import policyPlugin from '@once/plugin-policy-default';
import promptPlugin from '@once/plugin-prompt-default';
import storePlugin from '@once/plugin-store-jsonl';
import anthropicPlugin from '@once/plugin-provider-anthropic';
import openaiPlugin from '@once/plugin-provider-openai';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const cliArgs = process.argv.slice(2);
const providerArg = flag('--provider');
const modelArg = flag('--model');
const baseUrlArg = flag('--base-url');

const provider =
  providerArg ??
  (process.env.ANTHROPIC_API_KEY
    ? 'anthropic'
    : process.env.OPENAI_API_KEY
      ? 'openai'
      : process.env.DEEPSEEK_API_KEY
        ? 'deepseek'
        : undefined);
if (provider !== 'anthropic' && provider !== 'openai' && provider !== 'deepseek') {
  console.error(
    '需要 --provider anthropic|openai|deepseek，或设置 ANTHROPIC_API_KEY / OPENAI_API_KEY / DEEPSEEK_API_KEY',
  );
  process.exit(2);
}

const apiKey =
  provider === 'anthropic'
    ? process.env.ANTHROPIC_API_KEY
    : provider === 'openai'
      ? process.env.OPENAI_API_KEY
      : process.env.DEEPSEEK_API_KEY;
if (!apiKey) {
  console.error(
    `缺少 ${provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : provider === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY'}`,
  );
  process.exit(2);
}
if (!existsSync(join(rootDir, 'apps/cli/dist/main.js'))) {
  console.error('找不到构建产物，请先运行 npm run build');
  process.exit(2);
}

const defaultModel =
  provider === 'anthropic'
    ? 'anthropic/claude-sonnet-5-5'
    : provider === 'deepseek'
      ? 'openai/deepseek-chat'
      : 'openai/gpt-4.1';
const model = modelArg ?? defaultModel;
const baseUrl = baseUrlArg ?? (provider === 'deepseek' ? 'https://api.deepseek.com' : undefined);
const providerPlugin = provider === 'anthropic' ? anthropicPlugin : openaiPlugin;

const workspace = await mkdtemp(join(tmpdir(), 'once-real-'));
let host;
let failed = false;

try {
  await mkdir(join(workspace, 'src'), { recursive: true });
  await writeFile(join(workspace, 'package.json'), JSON.stringify({ type: 'module' }));
  await writeFile(join(workspace, 'src', 'value.js'), 'export const value = 1;\n');
  await writeFile(
    join(workspace, 'test.mjs'),
    "import { value } from './src/value.js';\n" +
      "if (value !== 2) { console.error('FAIL', value); process.exit(1); }\n" +
      "console.log('OK', value);\n",
  );

  const usedTools = new Set();
  host = await createHost({
    config: {
      model,
      cwd: workspace,
      dataDir: workspace,
      store: storePlugin.id,
      limits: { maxSteps: 20 },
      pluginsConfig: {
        [policyPlugin.id]: { mode: 'allow' },
        [providerPlugin.id]: {
          apiKey,
          ...(baseUrl ? { baseUrl } : {}),
          ...(provider === 'deepseek' ? { includeUsage: false } : {}),
        },
      },
    },
    configFiles: false,
    plugins: [
      providerPlugin,
      fsPlugin,
      shellPlugin,
      policyPlugin,
      promptPlugin,
      storePlugin,
    ],
    logger: {
      debug: () => undefined,
      info: () => undefined,
      warn: (message) => console.error(`[warn] ${message}`),
      error: (message, data) => console.error(`[error] ${message}`, data ?? ''),
    },
    onEvent: (event) => {
      if (event.type === 'text.delta') process.stdout.write(event.delta);
      else if (event.type === 'tool_call.start') {
        usedTools.add(event.name);
        process.stdout.write(`\n⚙ ${event.name}\n`);
      } else if (event.type === 'tool.completed') {
        const flat = event.content.replace(/\s+/g, ' ').slice(0, 240);
        process.stdout.write(`  ${event.isError ? '✗' : '✓'} ${event.name}: ${flat}\n`);
      } else if (event.type === 'turn.finished') {
        process.stdout.write(`\n[turn: ${event.reason}]\n`);
      }
    },
  });

  const session = await host.createSession();
  const result = await session.run(
    '工作目录里有一个 Node 项目。请按顺序完成：' +
      '1) 读取 src/value.js；2) 把 value 从 1 改成 2；3) 运行 node test.mjs 验证；4) 简短总结。' +
      '必须实际调用工具，不要臆造结果。',
  );

  const finalSource = await readFile(join(workspace, 'src', 'value.js'), 'utf8');
  const testRun = spawnSync(process.execPath, ['test.mjs'], {
    cwd: workspace,
    encoding: 'utf8',
    timeout: 30_000,
  });

  console.log('\n--- 验收 ---');
  console.log(`模型: ${model}`);
  console.log(`provider: ${provider}${baseUrl ? ` @ ${baseUrl}` : ''}`);
  console.log(`turn: ${result.reason}`);
  console.log(`使用工具: ${[...usedTools].join(', ') || '(none)'}`);
  console.log(`value 已更新: ${/value = 2/.test(finalSource)}`);
  console.log(`测试退出码: ${testRun.status}`);
  console.log(`测试输出: ${(testRun.stdout ?? '').trim() || '(empty)'}`);
  console.log(`消息数: ${session.view().messages.length}`);

  if (
    result.reason !== 'stop' ||
    !/value = 2/.test(finalSource) ||
    testRun.status !== 0 ||
    usedTools.size === 0
  ) {
    failed = true;
  }
} catch (err) {
  console.error(`真实模型验收失败: ${err instanceof Error ? err.message : String(err)}`);
  failed = true;
} finally {
  await host?.close();
  await rm(workspace, { recursive: true, force: true });
}

process.exit(failed ? 1 : 0);

function flag(name) {
  const index = cliArgs.indexOf(name);
  if (index < 0) return undefined;
  const value = cliArgs[index + 1];
  if (!value || value.startsWith('-')) {
    console.error(`${name} 需要一个值`);
    process.exit(2);
  }
  return value;
}
