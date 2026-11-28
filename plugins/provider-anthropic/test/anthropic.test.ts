import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, silentLogger } from '@once/plugin-sdk';
import type { ChatRequest, Provider, ProviderEvent } from '@once/plugin-sdk';
import anthropicPlugin, {
  ANTHROPIC_PROVIDER_ID,
  createAnthropicProvider,
} from '@once/plugin-provider-anthropic';

function request(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: 'claude-sonnet-5-5',
    system: [],
    messages: [{ role: 'user', blocks: [{ type: 'text', text: 'hi' }] }],
    tools: [],
    ...overrides,
  };
}

test('流式文本、usage、结束原因与请求头（跨 chunk SSE）', async () => {
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        usage: { input_tokens: 10, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你好' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '世界' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
  const text = sseText(events);
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += 7) chunks.push(text.slice(index, index + 7));
  const { fetchImpl, calls } = mockFetch(responseFromChunks(chunks));
  const provider = createAnthropicProvider({
    apiKey: 'test-key',
    baseUrl: 'https://example.test',
    fetchImpl,
  });

  const collected = await collect(provider, request(), new AbortController().signal);
  assert.equal(
    collected
      .filter((event): event is Extract<ProviderEvent, { type: 'text' }> => event.type === 'text')
      .map((event) => event.delta)
      .join(''),
    '你好世界',
  );
  const usage = collected.find((event) => event.type === 'usage');
  assert.deepEqual(usage, {
    type: 'usage',
    usage: {
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
    },
  });
  assert.deepEqual(collected.at(-1), { type: 'finish', reason: 'stop' });

  const call = calls[0];
  assert.ok(call);
  assert.equal(call.url, 'https://example.test/v1/messages');
  const headers = call.init.headers as Record<string, string>;
  assert.equal(headers['x-api-key'], 'test-key');
  assert.equal(headers['anthropic-version'], '2023-06-01');
  const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
  assert.equal(body.model, 'claude-sonnet-5-5');
  assert.equal(body.stream, true);
});

test('工具调用增量与 tool_calls 结束原因', async () => {
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 7 } } },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: {} },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"pa' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: 'th":"a.txt"}' },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use' },
      usage: { output_tokens: 3 },
    },
    { type: 'message_stop' },
  ];
  const { fetchImpl } = mockFetch(responseFromChunks([sseText(events)]));
  const provider = createAnthropicProvider({ apiKey: 'k', fetchImpl });

  const collected = await collect(provider, request(), new AbortController().signal);
  assert.deepEqual(collected[0], {
    type: 'tool_call_start',
    index: 0,
    id: 'toolu_1',
    name: 'read_file',
  });
  const json = collected
    .filter(
      (event): event is Extract<ProviderEvent, { type: 'tool_call_delta' }> =>
        event.type === 'tool_call_delta',
    )
    .map((event) => event.json)
    .join('');
  assert.equal(json, '{"path":"a.txt"}');
  assert.deepEqual(collected.at(-1), { type: 'finish', reason: 'tool_calls' });
});

test('thinking 增量映射为 reasoning', async () => {
  const events = [
    { type: 'message_start', message: { usage: {} } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先想' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '一下' } },
    { type: 'message_delta', delta: { stop_reason: 'max_tokens' } },
    { type: 'message_stop' },
  ];
  const { fetchImpl } = mockFetch(responseFromChunks([sseText(events)]));
  const provider = createAnthropicProvider({ apiKey: 'k', fetchImpl });

  const collected = await collect(provider, request(), new AbortController().signal);
  const reasoning = collected
    .filter(
      (event): event is Extract<ProviderEvent, { type: 'reasoning' }> =>
        event.type === 'reasoning',
    )
    .map((event) => event.delta)
    .join('');
  assert.equal(reasoning, '先想一下');
  assert.deepEqual(collected.at(-1), { type: 'finish', reason: 'length' });
});

test('请求翻译：system cache、assistant tool_use、tool_result 合并', async () => {
  const { fetchImpl, calls } = mockFetch(
    responseFromChunks([
      sseText([
        { type: 'message_start', message: { usage: {} } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
        { type: 'message_stop' },
      ]),
    ]),
  );
  const provider = createAnthropicProvider({ apiKey: 'k', fetchImpl });
  const req = request({
    system: [{ id: 's', text: 'sys', cache: true }],
    messages: [
      { role: 'user', blocks: [{ type: 'text', text: 'read' }] },
      {
        role: 'assistant',
        blocks: [
          { type: 'text', text: 'ok' },
          { type: 'tool_call', id: 'c1', name: 'read_file', input: { path: 'a.txt' } },
        ],
      },
      {
        role: 'tool',
        blocks: [{ type: 'tool_result', callId: 'c1', content: 'content', isError: false }],
      },
    ],
    tools: [
      {
        name: 'read_file',
        description: '读取',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        annotations: { readOnly: true },
      },
    ],
  });

  await collect(provider, req, new AbortController().signal);
  const body = JSON.parse(String(calls[0]?.init.body)) as {
    system: Array<Record<string, unknown>>;
    messages: Array<{ role: string; content: Array<Record<string, unknown>> }>;
    tools: Array<Record<string, unknown>>;
  };
  assert.deepEqual(body.system, [
    { type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } },
  ]);
  assert.deepEqual(body.messages.map((message) => message.role), ['user', 'assistant', 'user']);
  assert.equal(body.messages[1]?.content[1]?.type, 'tool_use');
  assert.equal(body.messages[1]?.content[1]?.input instanceof Object, true);
  assert.deepEqual(body.messages[2]?.content[0], {
    type: 'tool_result',
    tool_use_id: 'c1',
    content: 'content',
  });
  assert.equal(body.tools[0]?.name, 'read_file');
  assert.ok('input_schema' in (body.tools[0] ?? {}));
});

test('HTTP 错误映射为可读错误，且不泄露 API key', async () => {
  const { fetchImpl } = mockFetch(
    new Response(
      JSON.stringify({ error: { type: 'authentication_error', message: 'invalid key' } }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    ),
  );
  const provider = createAnthropicProvider({ apiKey: 'super-secret', fetchImpl });
  await assert.rejects(
    collect(provider, request(), new AbortController().signal),
    (err: unknown) =>
      err instanceof Error &&
      /401/.test(err.message) &&
      /authentication_error/.test(err.message) &&
      !err.message.includes('super-secret'),
  );
});

test('中途取消向 fetch 传播 AbortError', async () => {
  const fetchImpl = (() =>
    new Promise((_, reject) => {
      setTimeout(() => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      }, 5);
    })) as unknown as typeof fetch;
  const provider = createAnthropicProvider({ apiKey: 'k', fetchImpl });
  const controller = new AbortController();
  const running = collect(provider, request(), controller.signal);
  controller.abort();
  await assert.rejects(running, (err: unknown) => (err as Error).name === 'AbortError');
});

test('缺少 API key 时给出明确错误', async () => {
  const provider = createAnthropicProvider({ apiKey: '', fetchImpl: fetch });
  await assert.rejects(
    collect(provider, request(), new AbortController().signal),
    /API Key/,
  );
});

test('插件注册 anthropic provider', async () => {
  const harness = createHarness({
    harnessVersion: 'test',
    newId: (prefix) => `${prefix}-1`,
    logger: silentLogger,
  });
  const ctx = harness.createPluginContext({
    id: anthropicPlugin.id,
    dataDir: '/tmp/anthropic',
    config: { apiKey: 'k' },
    logger: silentLogger,
  });
  await anthropicPlugin.setup(ctx);
  harness.commitPlugin(anthropicPlugin.id);
  assert.deepEqual(harness.registry.snapshot().providers, [ANTHROPIC_PROVIDER_ID]);
});

function sseText(events: readonly unknown[]): string {
  return events
    .map((event) => {
      const type = (event as { type?: string }).type ?? 'message';
      return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    })
    .join('');
}

function responseFromChunks(chunks: readonly string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function mockFetch(response: Response): {
  fetchImpl: typeof fetch;
  calls: Array<{ url: string; init: RequestInit }>;
} {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return response;
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

async function collect(
  provider: Provider,
  req: ChatRequest,
  signal: AbortSignal,
): Promise<ProviderEvent[]> {
  const events: ProviderEvent[] = [];
  for await (const event of provider.stream(req, signal)) events.push(event);
  return events;
}
