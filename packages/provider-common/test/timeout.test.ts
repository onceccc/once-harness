import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { openEventStream } from '../src/index.ts';

test('服务端不响应时，首字节超时会中止等待', async () => {
  // 故意不写任何响应：模拟模型服务端卡死。
  const server = createServer(() => undefined);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  try {
    const startedAt = Date.now();
    await assert.rejects(
      () =>
        openEventStream(
          `http://127.0.0.1:${port}/v1/chat/completions`,
          { method: 'POST', body: '{}' },
          { timeoutMs: 150 },
        ),
      /首字节超时/,
    );

    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 2000, `应立即返回，实际耗时 ${elapsed}ms`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
