/** SSE 流事件。`data` 已去掉行首的 `data:` 前缀。 */
export interface SseEvent {
  readonly event?: string;
  readonly data: string;
}

/**
 * 解析 Server-Sent Events 流。
 *
 * 两家厂商都用 SSE，但分帧细节不同：
 * - OpenAI 只用 `data:`，以 `data: [DONE]` 结束。
 * - Anthropic 同时给 `event:` 与 `data:`，事件类型由 `event:` 决定。
 * 因此这里同时保留两种字段，由各自适配层决策。
 *
 * 关键坑：SSE 允许 CRLF 作为行分隔。若只按 `\n\n` 切分，Anthropic 之外的
 * 部分代理会返回 `\r\n\r\n`，导致永远切不开、流卡死。这里统一先归一为 LF。
 */
export async function* parseSseStream(body: ReadableStream<Uint8Array>): AsyncIterable<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const raw = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);

        const parsed = parseBlock(raw);
        if (parsed) yield parsed;

        boundary = buffer.indexOf('\n\n');
      }
    }

    // 流末尾可能残留一个没有空行结尾的事件块。
    const tail = parseBlock(buffer);
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}

function parseBlock(raw: string): SseEvent | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  let event: string | undefined;
  const dataLines: string[] = [];

  for (const line of trimmed.split('\n')) {
    if (line.startsWith(':')) continue; // 注释/心跳
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trim();
      continue;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).trimStart());
    }
  }

  if (dataLines.length === 0) return null;
  return event === undefined ? { data: dataLines.join('\n') } : { event, data: dataLines.join('\n') };
}

export interface OpenEventStreamOptions {
  /**
   * 首字节超时（毫秒）。
   *
   * 只覆盖「建立连接 + 等待响应头」阶段，**不限制流式读取时长**——
   * 长回答可能持续数分钟，用总时长超时会误杀正常请求。
   * 但不设这个超时，模型服务无响应时界面会无限等待，用户无从判断。
   */
  timeoutMs?: number;
}

/**
 * 发起流式请求并返回响应体。
 *
 * 非 2xx 时读取错误体一并抛出：厂商的错误信息（如额度不足、模型不存在）
 * 对排查至关重要，直接抛 `response.statusText` 会丢失这些信息。
 */
export async function openEventStream(
  url: string,
  init: RequestInit,
  options: OpenEventStreamOptions = {},
): Promise<ReadableStream<Uint8Array>> {
  const timeoutMs = options.timeoutMs ?? 60_000;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`模型服务在 ${timeoutMs}ms 内未响应（首字节超时）`));
    }, timeoutMs);
  });

  let response: Response;
  try {
    response = await Promise.race([
      fetch(url, {
        ...init,
        headers: {
          accept: 'text/event-stream',
          'content-type': 'application/json',
          ...init.headers,
        },
      }),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  if (!response.ok || !response.body) {
    let detail = '';
    try {
      detail = await response.text();
    } catch {
      detail = '';
    }
    throw new Error(
      `模型请求失败 ${response.status} ${response.statusText}${detail ? `：${detail.slice(0, 500)}` : ''}`,
    );
  }

  return response.body;
}

/** 拼接 base URL 与路径，容忍尾斜杠。 */
export function joinUrl(base: string, path: string): string {
  const left = base.endsWith('/') ? base.slice(0, -1) : base;
  const right = path.startsWith('/') ? path : `/${path}`;
  return `${left}${right}`;
}
