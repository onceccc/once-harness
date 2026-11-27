import assert from 'node:assert/strict';
import test from 'node:test';

import { joinUrl, parseSseStream, type SseEvent } from '../src/index.ts';

function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect(chunks: string[]): Promise<SseEvent[]> {
  const events: SseEvent[] = [];
  for await (const event of parseSseStream(streamFrom(chunks))) {
    events.push(event);
  }
  return events;
}

test('按 LF 空行分帧', async () => {
  const events = await collect(['data: {"a":1}\n\n', 'data: {"a":2}\n\n']);
  assert.deepEqual(events.map((event) => event.data), ['{"a":1}', '{"a":2}']);
});

test('按 CRLF 空行分帧（真实网关常见，只按 LF 切会永久卡住）', async () => {
  const events = await collect(['data: {"a":1}\r\n\r\n', 'data: {"a":2}\r\n\r\n']);
  assert.deepEqual(events.map((event) => event.data), ['{"a":1}', '{"a":2}']);
});

test('识别 event 字段', async () => {
  const events = await collect(['event: message_start\ndata: {"type":"message_start"}\n\n']);
  assert.equal(events[0]?.event, 'message_start');
  assert.equal(events[0]?.data, '{"type":"message_start"}');
});

test('一个事件被拆到多个 chunk 时仍能正确拼回', async () => {
  const events = await collect(['data: {"a":', '1}\n', '\n']);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.data, '{"a":1}');
});

test('多行 data 以换行拼接', async () => {
  const events = await collect(['data: line1\ndata: line2\n\n']);
  assert.equal(events[0]?.data, 'line1\nline2');
});

test('保留 [DONE] 标记供上层判断', async () => {
  const events = await collect(['data: [DONE]\n\n']);
  assert.equal(events[0]?.data, '[DONE]');
});

test('忽略注释行与空块', async () => {
  const events = await collect([': heartbeat\n\n', 'data: x\n\n']);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.data, 'x');
});

test('流末尾没有空行结尾的事件仍会被产出', async () => {
  const events = await collect(['data: tail']);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.data, 'tail');
});

test('joinUrl 容忍两侧斜杠', () => {
  assert.equal(joinUrl('https://a.com/v1', '/chat'), 'https://a.com/v1/chat');
  assert.equal(joinUrl('https://a.com/v1/', 'chat'), 'https://a.com/v1/chat');
  assert.equal(joinUrl('https://a.com/v1/', '/chat'), 'https://a.com/v1/chat');
});
