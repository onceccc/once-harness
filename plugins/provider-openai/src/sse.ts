/** 最小 SSE 解析：按行读取 event/data，支持 \r\n 与跨 chunk 的半行。 */

export interface SseMessage {
  event?: string;
  data: string;
}

export async function* readSse(
  response: Response,
  signal: AbortSignal,
): AsyncGenerator<SseMessage> {
  if (!response.body) throw new Error('SSE 响应没有 body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName: string | undefined;
  let dataLines: string[] = [];

  const flush = (): SseMessage | undefined => {
    if (dataLines.length === 0) {
      eventName = undefined;
      return undefined;
    }
    const message: SseMessage = {
      ...(eventName ? { event: eventName } : {}),
      data: dataLines.join('\n'),
    };
    eventName = undefined;
    dataLines = [];
    return message;
  };

  try {
    for (;;) {
      if (signal.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        let line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line === '') {
          const message = flush();
          if (message) yield message;
        } else if (line.startsWith(':')) {
          // 注释/心跳
        } else if (line.startsWith('event:')) {
          eventName = line.slice('event:'.length).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
        }
        newline = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim() !== '') {
      const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
      if (line.startsWith('data:')) dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
    }
    const tail = flush();
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}

export function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}
