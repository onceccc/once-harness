import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, silentLogger } from '@once/plugin-sdk';
import type { ChatRequest, Provider, ProviderEvent } from '@once/plugin-sdk';
import openaiPlugin, {
  buildOpenAIRequest,
  createOpenAIProvider,
  OPENAI_PROVIDER_ID,
} from '@once/plugin-provider-openai';

function request(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: 'gpt-4.1',
    system: [],
    messages: [{ role: 'user', blocks: [{ type: 'text', text: 'hi' }] }],
    tools: [],
    ...overrides,
  };
}

test('流式文本、usage、结束原因与请求头（跨 chunk）', async () => {
  const events: unknown[] = [
    chunk({ role: 'assistant', content: '' }),
    chunk({ content: '你' }),
    chunk({ content: '好' }),
    chunk({}, 'stop'),
    {
      id: 'chatcmpl',
      choices: [],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
        prompt_tokens_details: { cached_tokens: 2 },
      },
    },
    '[DONE]',
  ];
  const text = sseData(events);
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += 9) chunks.push(text.slice(index, index + 9));
  const { fetchImpl, calls } = mockFetch(responseFromChunks(chunks));
  const provider = createOpenAIProvider({
    apiKey: 'test-key',
    baseUrl: 'http://localhost:11434/v1',
    fetchImpl,
  });

  const collected = await collect(provider, request(), new AbortController().signal);
  assert.equal(
    collected
      .filter((event): event is Extract<ProviderEvent, { type: 'text' }> => event.type === 'text')
      .map((event) => event.delta)
      .join(''),
    '你好',
  );
  assert.deepEqual(collected.find((event) => event.type === 'usage'), {
    type: 'usage',
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cacheReadTokens: 2 },
  });
  assert.deepEqual(collected.at(-1), { type: 'finish', reason: 'stop' });

  const call = calls[0];
  assert.equal(call?.url, 'http://localhost:11434/v1/chat/completions');
  const headers = call?.init.headers as Record<string, string>;
  assert.equal(headers['authorization'], 'Bearer test-key');
  const body = JSON.parse(String(call?.init.body)) as Record<string, unknown>;
  assert.equal(body.stream, true);
  assert.deepEqual(body.stream_options, { include_usage: true });
});

test('工具调用分片、block index 映射与 tool_calls 结束原因', async () => {
  const events: unknown[] = [
    chunk({
      tool_calls: [
        {
          index: 0,
          id: 'call_1',
          type: 'function',
          function: { name: 'read_file', arguments: '' },
        },
      ],
    }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: '{"pa' } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }] }),
    chunk({}, 'tool_calls'),
    '[DONE]',
  ];
  const { fetchImpl } = mockFetch(responseFromChunks([sseData(events)]));
  const provider = createOpenAIProvider({ apiKey: 'k', fetchImpl });

  const collected = await collect(provider, request(), new AbortController().signal);
  assert.deepEqual(collected[0], {
    type: 'tool_call_start',
    index: 2,
    id: 'call_1',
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

test('reasoning_content 映射为 reasoning，length 结束', async () => {
  const events: unknown[] = [
    chunk({ reasoning_content: '先想' }),
    chunk({ reasoning_content: '一下' }),
    chunk({ content: '答案' }),
    chunk({}, 'length'),
    '[DONE]',
  ];
  const { fetchImpl } = mockFetch(responseFromChunks([sseData(events)]));
  const provider = createOpenAIProvider({ apiKey: 'k', fetchImpl });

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

test('请求翻译：system 合并、assistant tool_calls、tool 角色', async () => {
  const { fetchImpl, calls } = mockFetch(
    responseFromChunks([sseData([chunk({}, 'stop'), '[DONE]'])]),
  );
  const provider = createOpenAIProvider({ apiKey: 'k', fetchImpl });
  const req = request({
    system: [
      { id: 'a', text: '系统 A' },
      { id: 'b', text: '系统 B', cache: true },
    ],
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
    messages: Array<Record<string, unknown>>;
    tools: Array<{ function: Record<string, unknown> }>;
  };
  assert.deepEqual(body.messages[0], { role: 'system', content: '系统 A\n\n系统 B' });
  assert.deepEqual(body.messages[1], { role: 'user', content: 'read' });
  assert.equal(body.messages[2]?.role, 'assistant');
  assert.equal(body.messages[2]?.content, 'ok');
  const toolCalls = body.messages[2]?.tool_calls as Array<{
    function: { name: string; arguments: string };
  }>;
  assert.equal(toolCalls[0]?.function.name, 'read_file');
  assert.equal(toolCalls[0]?.function.arguments, '{"path":"a.txt"}');
  assert.deepEqual(body.messages[3], {
    role: 'tool',
    tool_call_id: 'c1',
    content: 'content',
  });
  assert.deepEqual(body.tools[0]?.function.parameters, {
    type: 'object',
    properties: { path: { type: 'string' } },
  });
});

test('includeUsage=false 时省略 stream_options（兼容部分网关）', () => {
  const body = buildOpenAIRequest(request(), 100, false);
  assert.equal('stream_options' in body, false);
  const withUsage = buildOpenAIRequest(request(), 100, true);
  assert.deepEqual(withUsage.stream_options, { include_usage: true });
});

test('HTTP 错误映射且不泄露 key', async () => {
  const { fetchImpl } = mockFetch(
    new Response(
      JSON.stringify({ error: { type: 'rate_limit', message: 'too many requests' } }),
      { status: 429, headers: { 'content-type': 'application/json' } },
    ),
  );
  const provider = createOpenAIProvider({ apiKey: 'super-secret', fetchImpl });
  await assert.rejects(
    collect(provider, request(), new AbortController().signal),
    (err: unknown) =>
      err instanceof Error &&
      /429/.test(err.message) &&
      /rate_limit/.test(err.message) &&
      !err.message.includes('super-secret'),
  );
});

test('取消向 fetch 传播 AbortError', async () => {
  const fetchImpl = (() =>
    new Promise((_, reject) => {
      setTimeout(() => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      }, 5);
    })) as unknown as typeof fetch;
  const provider = createOpenAIProvider({ apiKey: 'k', fetchImpl });
  const controller = new AbortController();
  const running = collect(provider, request(), controller.signal);
  controller.abort();
  await assert.rejects(running, (err: unknown) => (err as Error).name === 'AbortError');
});

test('缺少 API key 与插件注册', async () => {
  const provider = createOpenAIProvider({ apiKey: '', fetchImpl: fetch });
  await assert.rejects(
    collect(provider, request(), new AbortController().signal),
    /API Key/,
  );

  const harness = createHarness({
    harnessVersion: 'test',
    newId: (prefix) => `${prefix}-1`,
    logger: silentLogger,
  });
  const ctx = harness.createPluginContext({
    id: openaiPlugin.id,
    dataDir: '/tmp/openai',
    config: { apiKey: 'k' },
    logger: silentLogger,
  });
  await openaiPlugin.setup(ctx);
  harness.commitPlugin(openaiPlugin.id);
  assert.deepEqual(harness.registry.snapshot().providers, [OPENAI_PROVIDER_ID]);
});

function chunk(delta: Record<string, unknown>, finishReason: string | null = null): unknown {
  return {
    id: 'chatcmpl',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

function sseData(events: readonly unknown[]): string {
  return events
    .map((event) =>
      event === '[DONE]' ? 'data: [DONE]\n\n' : `data: ${JSON.stringify(event)}\n\n`,
    )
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
