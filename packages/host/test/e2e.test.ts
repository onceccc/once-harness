import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger } from '@once/kernel';
import {
  createHost,
  type ApprovalHandler,
  type ApprovalRequest,
  type HostOptions,
} from '@once/host';
import budgetPlugin, { COMPACTED_EVENT } from '@once/plugin-context-budget';
import policyPlugin from '@once/plugin-policy-default';
import promptPlugin from '@once/plugin-prompt-default';
import shellPlugin from '@once/plugin-tools-shell';
import storePlugin from '@once/plugin-store-jsonl';
import fsPlugin from '@once/plugin-tools-fs';
import type { HarnessEvent, Plugin } from '@once/kernel';
import {
  createScriptedProvider,
  providerPlugin,
  type ScriptedProvider,
} from '../../kernel/test/helpers.ts';

test('读取 → 修改 → 运行测试 → 压缩视图 → 持久化恢复', async () => {
  await withRoot(async (root) => {
    await prepareWorkspace(root);
    const script = createScriptedProvider([
      { toolCalls: [{ name: 'read_file', input: { path: 'src/value.js' } }] },
      {
        toolCalls: [
          {
            name: 'edit_file',
            input: {
              path: 'src/value.js',
              old_string: 'export const value = 1;',
              new_string: 'export const value = 2;',
            },
          },
        ],
      },
      { text: '已修改' },
      { toolCalls: [{ name: 'shell', input: { command: 'node test.mjs' } }] },
      { text: '完成' },
    ]);
    const approvals: ApprovalRequest[] = [];
    const events: HarnessEvent[] = [];
    const host = await createHost(
      options(root, script, {
        withStore: true,
        withShell: true,
        withBudget: true,
        approve: approving(approvals),
        onEvent: (event) => events.push(event),
      }),
    );

    const session = await host.createSession({ id: 'sess-e2e' });
    const first = await session.run('修复 value');
    assert.equal(first.reason, 'stop');
    const result = await session.run('运行测试');
    assert.equal(result.reason, 'stop');
    assert.match(await readFile(join(root, 'src', 'value.js'), 'utf8'), /value = 2/);

    const messages = session.view().messages;
    assert.equal(messages.length, 10);
    const shellResult = messages
      .flatMap((message) => message.blocks)
      .find((block) => block.type === 'tool_result' && block.content.includes('OK 2'));
    assert.ok(shellResult);
    if (shellResult?.type === 'tool_result') assert.equal(shellResult.isError, false);

    assert.deepEqual(
      approvals.map((request) => request.tool.name),
      ['edit_file', 'shell'],
    );
    assert.match(approvals[0]?.preview?.diff ?? '', /-export const value = 1;/);
    assert.match(approvals[0]?.preview?.diff ?? '', /\+export const value = 2;/);
    assert.match(approvals[1]?.preview?.title ?? '', /运行/);

    const lastRequest = script.calls.at(-1);
    assert.ok(lastRequest);
    assert.ok(lastRequest.system.some((section) => section.id === 'prompt.default'));
    assert.ok(lastRequest.system.some((section) => section.id === 'context.budget.summary'));
    const compacted = events.filter((event) => event.type === COMPACTED_EVENT);
    assert.ok(compacted.length > 0);
    assert.ok(compacted.every((event) => event.durable === false));

    await host.flush();
    assert.deepEqual(
      (await host.listSessions()).map((item) => item.id),
      ['sess-e2e'],
    );
    await host.close();

    const resumeScript = createScriptedProvider([]);
    const resumedHost = await createHost(
      options(root, resumeScript, { withStore: true, withShell: true, withBudget: true }),
    );
    const resumed = await resumedHost.resumeSession('sess-e2e');
    assert.deepEqual(resumed.view().messages, messages);
    assert.equal(resumed.view().status, 'idle');
    await resumedHost.close();
  });
});

test('审批拒绝后工具不执行，模型收到结构化错误并继续', async () => {
  await withRoot(async (root) => {
    const script = createScriptedProvider([
      { toolCalls: [{ name: 'write_file', input: { path: 'blocked.txt', content: 'x' } }] },
      { text: '已跳过写入' },
    ]);
    const approvals: ApprovalRequest[] = [];
    const host = await createHost(
      options(root, script, {
        approve: async (request) => {
          approvals.push(request);
          return { allowed: false, reason: '用户拒绝' };
        },
      }),
    );
    const session = await host.createSession();
    const result = await session.run('写入文件');
    assert.equal(result.reason, 'stop');

    assert.equal(approvals.length, 1);
    assert.match(approvals[0]?.preview?.diff ?? '', /\+x/);
    await assert.rejects(readFile(join(root, 'blocked.txt'), 'utf8'));

    const tool = session.view().messages[2]?.blocks[0];
    assert.equal(tool?.type, 'tool_result');
    if (tool?.type === 'tool_result') {
      assert.equal(tool.isError, true);
      assert.match(tool.content, /permission_denied/);
      assert.match(tool.content, /用户拒绝/);
    }
    const last = session.view().messages.at(-1);
    assert.equal(last?.role, 'assistant');
    await host.close();
  });
});

test('半截 turn 的 JSONL 在恢复时被修复为错误工具结果', async () => {
  await withRoot(async (root) => {
    const script = createScriptedProvider([
      { toolCalls: [{ name: 'read_file', input: { path: 'src/value.js' } }] },
      { text: '读取完成' },
    ]);
    const host = await createHost(
      options(root, script, {
        withStore: true,
        approve: approving([]),
      }),
    );
    const session = await host.createSession({ id: 'sess-crash' });
    await session.run('读取');
    await host.flush();
    await host.close();

    // 模拟崩溃：删除 assistant tool_call 之后的所有事件。
    const file = join(root, 'sessions', 'sess-crash', 'events.jsonl');
    const lines = (await readFile(file, 'utf8')).split('\n').filter((line) => line !== '');
    const parsed = lines.map((line) => JSON.parse(line) as HarnessEvent);
    let cutoff = parsed.length;
    for (let index = parsed.length - 1; index >= 0; index--) {
      const event = parsed[index];
      if (
        event?.type === 'message.committed' &&
        event.message.blocks.some((block) => block.type === 'tool_call')
      ) {
        cutoff = index + 1;
        break;
      }
    }
    await writeFile(file, parsed.slice(0, cutoff).map((event) => JSON.stringify(event)).join('\n') + '\n');

    const resumeScript = createScriptedProvider([]);
    const resumedHost = await createHost(
      options(root, resumeScript, { withStore: true, approve: approving([]) }),
    );
    const resumed = await resumedHost.resumeSession('sess-crash');
    assert.equal(resumed.view().status, 'interrupted');
    const last = resumed.view().messages.at(-1);
    assert.equal(last?.role, 'tool');
    const block = last?.blocks[0];
    assert.equal(block?.type, 'tool_result');
    if (block?.type === 'tool_result') {
      assert.equal(block.isError, true);
      assert.match(block.content, /工具执行前中断/);
    }
    await resumedHost.close();
  });
});

test('缺少工具插件时启动不崩溃，模型收到结构化错误后继续', async () => {
  await withRoot(async (root) => {
    const script = createScriptedProvider([
      { toolCalls: [{ name: 'read_file', input: { path: 'x' } }] },
      { text: '降级完成' },
    ]);
    const host = await createHost(
      options(root, script, { withFs: false }),
    );
    assert.equal(host.pluginStates().every((state) => state.state !== 'failed'), true);
    const session = await host.createSession();
    const result = await session.run('读取');
    assert.equal(result.reason, 'stop');
    const tool = session.view().messages[2]?.blocks[0];
    assert.equal(tool?.type, 'tool_result');
    if (tool?.type === 'tool_result') assert.match(tool.content, /tool_not_allowed/);
    assert.equal(session.view().messages.at(-1)?.role, 'assistant');
    await host.close();
  });
});

interface Options {
  withStore?: boolean;
  withShell?: boolean;
  withFs?: boolean;
  withBudget?: boolean;
  approve?: ApprovalHandler;
  onEvent?: (event: HarnessEvent) => void;
}

function options(root: string, script: ScriptedProvider, opts: Options = {}): HostOptions {
  const plugins: Plugin[] = [providerPlugin('scripted-provider', script.provider), policyPlugin, promptPlugin];
  if (opts.withFs !== false) plugins.push(fsPlugin);
  if (opts.withShell) plugins.push(shellPlugin);
  if (opts.withBudget) plugins.push(budgetPlugin);
  if (opts.withStore) plugins.push(storePlugin);

  return {
    config: {
      model: 'scripted/model',
      cwd: root,
      dataDir: root,
      ...(opts.withStore ? { store: storePlugin.id } : {}),
      pluginsConfig: {
        [policyPlugin.id]: { mode: 'ask' },
        ...(opts.withBudget
          ? {
              [budgetPlugin.id]: {
                maxInputTokens: 80,
                keepRecentMessages: 4,
                summaryMaxChars: 500,
              },
            }
          : {}),
      },
    },
    configFiles: false,
    plugins,
    logger: silentLogger,
    ...(opts.approve ? { approve: opts.approve } : {}),
    ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
  };
}

function approving(approvals: ApprovalRequest[]): ApprovalHandler {
  return async (request) => {
    approvals.push(request);
    return { allowed: true, scope: 'once' };
  };
}

async function prepareWorkspace(root: string): Promise<void> {
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  await writeFile(join(root, 'src', 'value.js'), 'export const value = 1;\n');
  await writeFile(
    join(root, 'test.mjs'),
    "import { value } from './src/value.js';\n" +
      "if (value !== 2) { console.error('FAIL', value); process.exit(1); }\n" +
      "console.log('OK', value);\n",
  );
}

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'once-e2e-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
