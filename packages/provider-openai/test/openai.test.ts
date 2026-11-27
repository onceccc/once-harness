import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ServerResponse } from 'node:http';
import test from 'node:test';

import type { ChatRequest, StreamEvent } from '@once-harness/core';
import { OpenAiProvider } from '../src/index.ts';

interface Captured {
  path: string;
  body: Record<string, unknown>;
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
      captured.push({ path: req.url ?? '', body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {} });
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

function sendSse(res: ServerResponse, chunks: string[]): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const chunk of chunks) res.write(chunk);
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
        blocks: [{ type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a.txt' } }],
        createdAt: 1,
      },
      {
        id: 'm3',
        role: 'tool',
        blocks: [{ type: 'tool_result', toolUseId: 'call_1', content: '文件内容' }],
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

async function drain(provider: OpenAiProvider, request: ChatRequest): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of provider.stream(request)) events.push(event);
  return events;
}

test('解析文本、分片工具参数、usage 与结束原因', async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\\"pa"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"a.txt\\"}"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
    'data: {"usage":{"prompt_tokens":12,"completion_tokens":7},"choices":[]}\n\n',
    'data: [DONE]\n\n',
  ];

  await withStubServer(
    (res) => sendSse(res, chunks),
    async (baseUrl) => {
      const events = await drain(new OpenAiProvider({ apiKey: 'k', baseUrl }), baseRequest());

      assert.deepEqual(events[0], { type: 'text_delta', text: '你好' });
      assert.deepEqual(events[1], { type: 'tool_use_start', id: 'call_1', name: 'read_file' });

      const json = events
        .filter((event): event is Extract<StreamEvent, { type: 'tool_use_delta' }> => event.type === 'tool_use_delta')
        .map((event) => event.json)
        .join('');
      assert.equal(json, '{"path":"a.txt"}');

      assert.ok(events.some((event) => event.type === 'usage' && event.inputTokens === 12));
      assert.deepEqual(events.at(-1), { type: 'done', stopReason: 'tool_use' });
    },
  );
});

test('CRLF 分帧的网关也能正常解析', async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"content":"A"}}]}\r\n\r\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\r\n\r\n',
    'data: [DONE]\r\n\r\n',
  ];

  await withStubServer(
    (res) => sendSse(res, chunks),
    async (baseUrl) => {
      const events = await drain(new OpenAiProvider({ apiKey: 'k', baseUrl }), baseRequest());
      assert.ok(events.some((event) => event.type === 'text_delta' && event.text === 'A'));
      assert.deepEqual(events.at(-1), { type: 'done', stopReason: 'end_turn' });
    },
  );
});

test('请求体把 assistant 工具调用与 tool 结果翻译成 OpenAI 结构', async () => {
  await withStubServer(
    (res) => sendSse(res, ['data: [DONE]\n\n']),
    async (baseUrl, captured) => {
      await drain(new OpenAiProvider({ apiKey: 'k', baseUrl }), baseRequest());

      const body = captured[0]?.body;
      assert.ok(body);
      const messages = body.messages as Array<Record<string, unknown>>;

      assert.equal(messages[0]?.role, 'system');
      assert.equal(messages[0]?.content, '你是助手');

      const assistant = messages.find((message) => message.role === 'assistant');
      assert.ok(assistant);
      const toolCalls = assistant.tool_calls as Array<Record<string, unknown>>;
      assert.equal(toolCalls.length, 1);
      assert.equal((toolCalls[0]?.function as { name: string }).name, 'read_file');

      // 内核用一条 tool 消息装多个结果，OpenAI 要求每个结果一条独立消息
      const toolMessage = messages.find((message) => message.role === 'tool');
      assert.ok(toolMessage);
      assert.equal(toolMessage.tool_call_id, 'call_1');
      assert.equal(toolMessage.content, '文件内容');

      assert.equal(body.stream, true);
      assert.deepEqual(body.stream_options, { include_usage: true });
    },
  );
});

test('非 2xx 响应把错误体带进异常信息', async () => {
  await withStubServer(
    (res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
    },
    async (baseUrl) => {
      const provider = new OpenAiProvider({ apiKey: 'bad', baseUrl });
      await assert.rejects(
        () => drain(provider, baseRequest()),
        (error: Error) => error.message.includes('401') && error.message.includes('invalid api key'),
      );
    },
  );
});
