import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHost } from '@once/host';
import { isProcessAlive } from '@once/platform';
import { createTestKernel, silentLogger } from '@once/plugin-sdk';
import mcpPlugin, { MCP_PLUGIN_ID, toToolResult } from '@once/plugin-mcp-bridge';
import { createScriptedProvider, providerPlugin } from '../../../packages/kernel/test/helpers.ts';

const FIXTURE = `import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';

const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const rl = createInterface({ input: process.stdin });
const pidFile = process.argv[2];
if (pidFile) writeFileSync(pidFile, String(process.pid));

rl.on('line', (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const { id, method, params } = message;
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'fixture', version: '1.0.0' },
    } });
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: [
      { name: 'echo', description: '回显', inputSchema: {
          type: 'object', properties: { value: { type: 'string' } }, required: ['value'],
        }, annotations: { readOnlyHint: true } },
      { name: 'write', description: '写入', inputSchema: { type: 'object' },
        annotations: { destructiveHint: true } },
      { name: 'fail', description: '失败', inputSchema: { type: 'object' } },
    ] } });
    return;
  }
  if (method === 'tools/call') {
    const name = params && params.name;
    if (name === 'echo') {
      send({ jsonrpc: '2.0', id, result: {
        content: [{ type: 'text', text: 'echo:' + String(params.arguments && params.arguments.value) }],
      } });
    } else if (name === 'fail') {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'boom' }], isError: true } });
    } else {
      send({ jsonrpc: '2.0', id, result: {
        content: [{ type: 'text', text: 'written' }],
        structuredContent: { ok: true },
      } });
    }
    return;
  }
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown method' } });
  }
});
`;

test('MCP Bridge 发现工具、映射注解并调用 tools/call', async () => {
  await withFixture(async (script, pidFile) => {
    const kernel = createTestKernel();
    await kernel.loadPlugin(mcpPlugin, {
      command: process.execPath,
      args: [script, pidFile],
      timeoutMs: 5_000,
    });
    try {
      const tools = kernel.harness.registry.listTools();
      assert.deepEqual(
        tools.map((tool) => tool.name),
        ['echo', 'write', 'fail'],
      );
      const echoSpec = tools.find((tool) => tool.name === 'echo');
      assert.equal(echoSpec?.annotations?.readOnly, true);
      assert.equal(echoSpec?.annotations?.risk, 'low');
      const writeSpec = tools.find((tool) => tool.name === 'write');
      assert.equal(writeSpec?.annotations?.readOnly, false);
      assert.equal(writeSpec?.annotations?.destructive, true);
      assert.equal(writeSpec?.annotations?.risk, 'high');

      const echo = kernel.harness.registry.resolveTool('echo');
      assert.ok(echo);
      const result = await echo.execute(
        { value: 'hi' },
        {
          sessionId: 's',
          callId: 'c',
          cwd: '/work',
          signal: new AbortController().signal,
          log: silentLogger,
        },
      );
      assert.equal(result.content, 'echo:hi');
      assert.equal(result.isError, undefined);

      const fail = kernel.harness.registry.resolveTool('fail');
      assert.ok(fail);
      const failed = await fail.execute(
        {},
        {
          sessionId: 's',
          callId: 'c2',
          cwd: '/work',
          signal: new AbortController().signal,
          log: silentLogger,
        },
      );
      assert.equal(failed.isError, true);
      assert.equal(failed.content, 'boom');

      await waitFor(() => existsSync(pidFile), 1_000, 'MCP pid 文件');
      const pid = Number((await readFile(pidFile, 'utf8')).trim());
      assert.equal(isProcessAlive(pid), true);
    } finally {
      await kernel.harness.revokePlugin(MCP_PLUGIN_ID);
    }

    const pid = Number((await readFile(pidFile, 'utf8')).trim());
    await waitFor(() => !isProcessAlive(pid), 3_000, 'MCP 子进程退出');
  });
});

test('reload 重新 spawn，旧子进程被清理', async () => {
  await withFixture(async (script, pidFile) => {
    const kernel = createTestKernel();
    const config = { command: process.execPath, args: [script, pidFile], timeoutMs: 5_000 };
    await kernel.loadPlugin(mcpPlugin, config);
    await waitFor(() => existsSync(pidFile), 1_000, '第一次 pid');
    const firstPid = Number((await readFile(pidFile, 'utf8')).trim());
    await kernel.harness.revokePlugin(MCP_PLUGIN_ID);
    await waitFor(() => !isProcessAlive(firstPid), 3_000, '第一次子进程退出');

    await rm(pidFile, { force: true });
    await kernel.loadPlugin(mcpPlugin, config);
    try {
      await waitFor(() => existsSync(pidFile), 1_000, '第二次 pid');
      const secondPid = Number((await readFile(pidFile, 'utf8')).trim());
      assert.notEqual(secondPid, firstPid);
      assert.equal(isProcessAlive(secondPid), true);
    } finally {
      await kernel.harness.revokePlugin(MCP_PLUGIN_ID);
    }
  });
});

test('MCP 工具经 Host dispatch 走审批与审计路径', async () => {
  await withFixture(async (script, pidFile) => {
    const provider = createScriptedProvider([
      { toolCalls: [{ id: 'c1', name: 'echo', input: { value: 'hi' } }] },
      { text: 'done' },
    ]);
    const approvals: string[] = [];
    const host = await createHost({
      config: {
        model: 'scripted/model',
        cwd: '/work',
        dataDir: dirname(pidFile),
        pluginsConfig: {
          [MCP_PLUGIN_ID]: { command: process.execPath, args: [script, pidFile], timeoutMs: 5_000 },
        },
      },
      configFiles: false,
      plugins: [mcpPlugin, providerPlugin('prov', provider.provider)],
      approve: async (request) => {
        approvals.push(request.tool.name);
        return { allowed: true, scope: 'once' };
      },
      logger: silentLogger,
    });
    try {
      const session = await host.createSession();
      const result = await session.run('go');
      assert.equal(result.reason, 'stop');
      assert.deepEqual(approvals, ['echo']);
      const completed = session
        .view()
        .messages.flatMap((message) => message.blocks)
        .find((block) => block.type === 'tool_result');
      assert.equal(completed?.type === 'tool_result' ? completed.isError : true, false);
      assert.equal(completed?.type === 'tool_result' ? completed.content : '', 'echo:hi');
    } finally {
      await host.close();
    }
  });
});

test('缺少 command 时 setup 失败', async () => {
  const kernel = createTestKernel();
  await assert.rejects(kernel.loadPlugin(mcpPlugin, {}), /缺少 command/);
  await kernel.harness.revokePlugin(MCP_PLUGIN_ID);
});

test('toToolResult 处理文本、图片与结构化内容', () => {
  assert.deepEqual(toToolResult({ content: [{ type: 'text', text: 'a' }] }), { content: 'a' });
  assert.deepEqual(
    toToolResult({
      content: [
        { type: 'text', text: 'a' },
        { type: 'image' },
        { type: 'resource', resource: { uri: 'x' } },
      ],
    }),
    { content: 'a\n[image]\n{"uri":"x"}' },
  );
  assert.deepEqual(toToolResult({ content: [], isError: true }), {
    content: '{"content":[],"isError":true}',
    isError: true,
  });
});

async function waitFor(
  predicate: () => boolean,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待${label}超时`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function withFixture(run: (script: string, pidFile: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'once-mcp-'));
  const script = join(dir, 'server.mjs');
  const pidFile = join(dir, 'server.pid');
  await writeFile(script, FIXTURE);
  try {
    await run(script, pidFile);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
