import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { McpClient, createMcpTools, toInputSchema } from '../src/mcp/index.ts';

const fixture = fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url));

async function withClient(run: (client: McpClient) => Promise<void>): Promise<void> {
  const client = await McpClient.connect(process.execPath, [fixture], { timeoutMs: 5000 });
  try {
    await run(client);
  } finally {
    client.close();
  }
}

test('完成握手并列出工具', async () => {
  await withClient(async (client) => {
    const tools = await client.listTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.name, 'echo');
    assert.equal(tools[0]?.description, '原样回显 text 参数');
  });
});

test('调用工具并还原文本内容', async () => {
  await withClient(async (client) => {
    const result = await client.callTool('echo', { text: '你好' });
    assert.equal(result.isError, undefined);
    assert.equal(result.content, 'echo: 你好');
  });
});

test('把 MCP 工具包装成与内置工具同构的 Tool', async () => {
  await withClient(async (client) => {
    const specs = await client.listTools();
    const tools = createMcpTools(client, specs);

    assert.equal(tools.length, 1);
    const tool = tools[0];
    assert.ok(tool);
    assert.equal(tool.spec.name, 'echo');
    // 外部工具的影响范围不可知，必须串行且需要审批
    assert.equal(tool.concurrency, 'exclusive');
    assert.equal(tool.risk, 'ask');
    assert.deepEqual(tool.spec.inputSchema.required, ['text']);

    const result = await tool.execute({ text: 'abc' }, {
      agentId: 'test',
      turnId: 't',
      cwd: '/tmp',
      shell: { platform: 'darwin', kind: 'zsh', executable: '/bin/zsh', buildArgs: () => [] },
      signal: new AbortController().signal,
      emit: () => undefined,
    });
    assert.equal(result.content, 'echo: abc');
  });
});

test('schema 收敛为内核支持的子集，保留属性与必填', () => {
  const schema = toInputSchema({
    type: 'object',
    properties: {
      path: { type: 'string', description: '路径' },
      count: { type: 'number' },
      weird: { type: 'null' },
    },
    required: ['path', 123],
  });

  assert.equal(schema.type, 'object');
  assert.equal(schema.properties?.path?.type, 'string');
  assert.equal(schema.properties?.count?.type, 'number');
  // 不支持的类型降级为 string，而不是丢弃该字段
  assert.equal(schema.properties?.weird?.type, 'string');
  // 非字符串的 required 项被过滤
  assert.deepEqual(schema.required, ['path']);
});
