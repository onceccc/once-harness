import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ServerResponse } from 'node:http';
import test from 'node:test';

import type { ChatRequest, StreamEvent } from '@once-harness/core';
import { AnthropicProvider } from '../src/index.ts';

interface Captured {
  path: string;
  body: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
}

async function withStubServer(
  reply: (res: ServerResponse) => void,
  run: (baseUrl: string, captured: Captured[]) => Promise<void>,
): Promise<void> {
  const captured: Captured[] = [];

  const server = createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      raw += chunk;
    });
    req.on('end', () => {
      captured.push({
        path: req.url ?? '',
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
        headers: req.headers,
      });
      reply(res);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  try {
    await run(`http://127.0.0.1:${port}`, captured);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function sendSse(res: ServerResponse, blocks: Array<{ event: string; data: unknown }>): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const block of blocks) {
    res.write(`event: ${block.event}\ndata: ${JSON.stringify(block.data)}\n\n`);
  }
  res.end();
}

function baseRequest(): ChatRequest {
  return {
    model: 'test-model',
    system: '你是助手',
    messages: [
      { id: 'm1', role: 'user', blocks: [{ type: 'text', text: '读一下 a.txt' }], createdAt: 0 },
      {
        id: 'm2',
        role: 'assistant',
        blocks: [{ type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.txt' } }],
        createdAt: 1,
      },
      {
        id: 'm3',
        role: 'tool',
        blocks: [{ type: 'tool_result', toolUseId: 'toolu_1', content: '文件内容' }],
        createdAt: 2,
      },
    ],
    tools: [
      {
        name: 'read_file',
        description: '读取文件',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      },
    ],
  };
}

async function drain(provider: AnthropicProvider, request: ChatRequest): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of provider.stream(request)) events.push(event);
  return events;
}

test('解析文本、tool_use 索引映射与 stop_reason', async () => {
  const blocks = [
    { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 15 } } } },
    { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } },
    {
      event: 'content_block_delta',
      data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '好的' } },
    },
    { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
    {
      event: 'content_block_start',
      data: {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_file' },
      },
    },
    {
      event: 'content_block_delta',
      data: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":' } },
    },
    {
      event: 'content_block_delta',
      data: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"a.txt"}' } },
    },
    { event: 'content_block_stop', data: { type: 'content_block_stop', index: 1 } },
    {
      event: 'message_delta',
      data: { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } },
    },
    { event: 'message_stop', data: { type: 'message_stop' } },
  ];

  await withStubServer(
    (res) => sendSse(res, blocks),
    async (baseUrl) => {
      const events = await drain(new AnthropicProvider({ apiKey: 'k', baseUrl }), baseRequest());

      assert.ok(events.some((event) => event.type === 'usage' && event.inputTokens === 15));
      assert.ok(events.some((event) => event.type === 'text_delta' && event.text === '好的'));
      assert.ok(
        events.some((event) => event.type === 'tool_use_start' && event.id === 'toolu_1' && event.name === 'read_file'),
      );

      const json = events
        .filter((event): event is Extract<StreamEvent, { type: 'tool_use_delta' }> => event.type === 'tool_use_delta')
        .map((event) => event.json)
        .join('');
      assert.equal(json, '{"path":"a.txt"}');

      assert.deepEqual(events.at(-1), { type: 'done', stopReason: 'tool_use' });
    },
  );
});

test('请求体把 system 独立传递，工具结果放进 user 消息', async () => {
  await withStubServer(
    (res) => sendSse(res, [{ event: 'message_stop', data: { type: 'message_stop' } }]),
    async (baseUrl, captured) => {
      await drain(new AnthropicProvider({ apiKey: 'k', baseUrl }), baseRequest());

      const body = captured[0]?.body;
      assert.ok(body);
      assert.equal(body.system, '你是助手');

      const messages = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
      assert.equal(messages[0]?.role, 'user');
      assert.equal(messages[1]?.role, 'assistant');
      assert.equal(messages[2]?.role, 'user');

      const assistantBlocks = messages[1]?.content ?? [];
      assert.equal(assistantBlocks[0]?.type, 'tool_use');

      // 关键：tool_result 必须位于 user 消息内，而不是独立的 tool 角色
      const toolResultBlock = messages[2]?.content?.[0];
      assert.equal(toolResultBlock?.type, 'tool_result');
      assert.equal(toolResultBlock?.tool_use_id, 'toolu_1');

      const tools = body.tools as Array<Record<string, unknown>>;
      assert.ok(tools[0]?.input_schema);
      assert.equal(captured[0]?.headers['anthropic-version'], '2023-06-01');
    },
  );
});

test('连续同角色消息会合并（Anthropic 拒绝非交替序列）', async () => {
  const request: ChatRequest = {
    model: 'm',
    system: 's',
    messages: [
      { id: 'm1', role: 'user', blocks: [{ type: 'text', text: '第一步' }], createdAt: 0 },
      {
        id: 'm2',
        role: 'assistant',
        blocks: [{ type: 'tool_use', id: 't1', name: 'bash', input: { command: 'ls' } }],
        createdAt: 1,
      },
      { id: 'm3', role: 'tool', blocks: [{ type: 'tool_result', toolUseId: 't1', content: 'a.ts' }], createdAt: 2 },
      { id: 'm4', role: 'user', blocks: [{ type: 'text', text: '继续' }], createdAt: 3 },
    ],
    tools: [],
  };

  await withStubServer(
    (res) => sendSse(res, [{ event: 'message_stop', data: { type: 'message_stop' } }]),
    async (baseUrl, captured) => {
      await drain(new AnthropicProvider({ apiKey: 'k', baseUrl }), request);

      const messages = captured[0]?.body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
      // tool_result 与后续 user 文本应合并为同一条 user 消息
      assert.equal(messages.length, 3);
      assert.equal(messages[2]?.role, 'user');
      assert.equal(messages[2]?.content.length, 2);
      assert.equal(messages[2]?.content[0]?.type, 'tool_result');
      assert.equal(messages[2]?.content[1]?.type, 'text');
    },
  );
});

test('非 2xx 响应把错误体带进异常信息', async () => {
  await withStubServer(
    (res) => {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'rate limit exceeded' } }));
    },
    async (baseUrl) => {
      const provider = new AnthropicProvider({ apiKey: 'k', baseUrl });
      await assert.rejects(
        () => drain(provider, baseRequest()),
        (error: Error) => error.message.includes('429') && error.message.includes('rate limit'),
      );
    },
  );
});
