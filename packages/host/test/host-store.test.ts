import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger } from '@once/kernel';
import { createHost, HostError, type HostOptions } from '@once/host';
import { createMemoryDistribution } from '@once/host/demo';
import storePlugin from '@once/plugin-store-jsonl';

test('durable 事件写入 JSONL，关闭后可 resume 并继续对话', async () => {
  await withRoot(async (root) => {
    const first = await createHost(hostOptions(root));
    assert.equal(first.hasStore(), true);
    assert.equal(
      first.pluginStates().find((state) => state.id === storePlugin.id)?.state,
      'active',
    );

    const session = await first.createSession({ id: 'sess-store-1' });
    const result = await session.run('hello');
    assert.equal(result.reason, 'stop');
    const messages = session.view().messages;
    assert.equal(messages.length, 4);

    await first.flush();
    const raw = await readFile(
      join(root, 'sessions', 'sess-store-1', 'events.jsonl'),
      'utf8',
    );
    assert.match(raw, /"type":"turn\.finished"/);
    const summaries = await first.listSessions();
    assert.equal(summaries[0]?.id, 'sess-store-1');
    await first.close();

    const second = await createHost(hostOptions(root));
    const resumed = await second.resumeSession('sess-store-1');
    assert.deepEqual(resumed.view().messages, messages);
    assert.equal(resumed.view().status, 'idle');

    const continued = await resumed.run('again');
    assert.equal(continued.reason, 'stop');
    assert.equal(resumed.view().messages.length, messages.length + 4);
    await second.flush();
    await second.close();
  });
});

test('同一数据目录的第二个宿主在 store 初始化时被拒绝，并完成插件清理', async () => {
  await withRoot(async (root) => {
    const first = await createHost(hostOptions(root));
    try {
      await assert.rejects(
        createHost(hostOptions(root)),
        (err: unknown) => err instanceof HostError && err.code === 'store_init_failed',
      );
    } finally {
      await first.close();
    }
  });
});

test('未配置 store 且只有一个 store 插件时自动选择', async () => {
  await withRoot(async (root) => {
    const options = hostOptions(root);
    const host = await createHost({
      ...options,
      config: { ...options.config, store: undefined },
    });
    assert.equal(host.hasStore(), true);
    await host.close();
  });
});

test('config.store 与实际注册的插件不一致时退化为内存会话', async () => {
  await withRoot(async (root) => {
    const host = await createHost({
      ...hostOptions(root),
      config: {
        ...hostOptions(root).config,
        store: 'missing-store',
      },
    });
    assert.equal(host.hasStore(), false);
    assert.deepEqual(await host.listSessions(), []);
    await assert.rejects(
      host.resumeSession('sess-x'),
      (err: unknown) => err instanceof HostError && err.code === 'store_unavailable',
    );
    await host.close();
  });
});

test('通过配置解析并加载裸包插件，store 使用宿主数据目录', async () => {
  await withRoot(async (root) => {
    const options = hostOptions(root);
    const host = await createHost({
      ...options,
      config: {
        ...options.config,
        plugins: [storePlugin.id],
      },
      plugins: createMemoryDistribution({ policyMode: 'allow' }),
    });
    assert.equal(host.hasStore(), true);
    assert.equal(
      host.pluginStates().find((state) => state.id === storePlugin.id)?.state,
      'active',
    );

    const session = await host.createSession({ id: 'sess-loaded' });
    await session.run('hello');
    await host.flush();
    const raw = await readFile(
      join(root, 'sessions', 'sess-loaded', 'events.jsonl'),
      'utf8',
    );
    assert.match(raw, /"type":"session\.created"/);
    await host.close();
  });
});

function hostOptions(root: string): HostOptions {
  return {
    config: {
      model: 'mock/scripted',
      cwd: '/work',
      dataDir: root,
      store: storePlugin.id,
      pluginsConfig: { '@once/plugin-demo-policy': { mode: 'allow' } },
    },
    configFiles: false,
    plugins: [storePlugin, ...createMemoryDistribution({ policyMode: 'allow' })],
    logger: silentLogger,
  };
}

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'once-host-store-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
