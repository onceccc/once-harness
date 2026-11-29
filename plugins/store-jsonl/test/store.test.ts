import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHarness, silentLogger, type HarnessEvent } from '@once/plugin-sdk';
import storePlugin, {
  createJsonlStore,
  JsonlSessionStore,
  SessionNotFoundError,
  StoreLockedError,
} from '@once/plugin-store-jsonl';

function created(seq: number, sessionId = 's1'): HarnessEvent {
  return {
    type: 'session.created',
    seq,
    at: 1000 + seq,
    sessionId,
    durable: true,
    cwd: '/work',
    model: 'scripted/model',
    harnessVersion: 'test',
    plugins: [],
  };
}

function modelChanged(seq: number, model: string, sessionId = 's1'): HarnessEvent {
  return {
    type: 'session.model.changed',
    seq,
    at: 1000 + seq,
    sessionId,
    durable: true,
    model,
  };
}

function started(seq: number, sessionId = 's1'): HarnessEvent {
  return {
    type: 'turn.started',
    seq,
    at: 1000 + seq,
    sessionId,
    turnId: `t-${seq}`,
    durable: true,
    input: { text: 'hi' },
  };
}

function committed(seq: number, sessionId = 's1'): HarnessEvent {
  return {
    type: 'message.committed',
    seq,
    at: 1000 + seq,
    sessionId,
    turnId: 't-1',
    durable: true,
    message: { role: 'assistant', blocks: [{ type: 'text', text: 'ok' }] },
  };
}

function finished(seq: number, sessionId = 's1'): HarnessEvent {
  return {
    type: 'turn.finished',
    seq,
    at: 1000 + seq,
    sessionId,
    turnId: 't-1',
    durable: true,
    reason: 'stop',
  };
}

test('append / load / list 往返，缺失会话报告明确错误', async () => {
  await withRoot(async (root) => {
    const store = createJsonlStore({ root });
    await store.init();
    const events = [created(1), started(2), committed(3)];
    await store.append('s1', events);

    assert.deepEqual(await store.load('s1'), events);
    const summaries = await store.list();
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0]?.id, 's1');
    assert.equal(summaries[0]?.cwd, '/work');
    assert.equal(summaries[0]?.createdAt, 1001);
    assert.equal(summaries[0]?.updatedAt, 1003);

    await assert.rejects(store.load('missing'), SessionNotFoundError);
    await store.close();
  });
});

test('list 使用最后一次 session.model.changed 的模型', async () => {
  await withRoot(async (root) => {
    const store = createJsonlStore({ root });
    await store.init();
    await store.append('s1', [
      created(1),
      modelChanged(2, 'prov/next'),
      started(3),
      modelChanged(4, 'prov/final'),
    ]);
    const summaries = await store.list();
    assert.equal(summaries[0]?.model, 'prov/final');
    assert.equal(summaries[0]?.updatedAt, 1004);
    await store.close();
  });
});

test('崩溃留下的半行被忽略，其余事件可恢复', async () => {
  await withRoot(async (root) => {
    const store = createJsonlStore({ root });
    await store.init();
    await store.append('s1', [created(1), started(2)]);
    await store.close();

    await appendFile(join(root, 'sessions', 's1', 'events.jsonl'), '{"seq":3,"type":');

    const reopened = createJsonlStore({ root });
    await reopened.init();
    const events = await reopened.load('s1');
    assert.equal(events.length, 2);
    await reopened.close();
  });
});

test('同一数据目录只允许一个写者；关闭后锁释放', async () => {
  await withRoot(async (root) => {
    const first = createJsonlStore({ root });
    await first.init();

    const second = createJsonlStore({ root });
    await assert.rejects(second.init(), StoreLockedError);

    await first.close();
    await second.init();
    await second.close();
  });
});

test('stale lock 被接管，新写者可以启动', async () => {
  await withRoot(async (root) => {
    await mkdir(join(root, 'run'), { recursive: true });
    const lockPath = join(root, 'run', 'store.lock');
    await writeFile(
      lockPath,
      `${JSON.stringify({ pid: 2_147_483_646, token: 'dead-writer', startedAt: 0 })}\n`,
    );

    const store = createJsonlStore({ root });
    await store.init();
    const current = JSON.parse(await readFile(lockPath, 'utf8')) as { token: string };
    assert.notEqual(current.token, 'dead-writer');
    await store.close();
    await assert.rejects(readFile(lockPath, 'utf8'));
  });
});

test('close 只释放 token 匹配的锁，不删除接管者的锁', async () => {
  await withRoot(async (root) => {
    const store = createJsonlStore({ root });
    await store.init();
    await writeFile(
      store.lockFile,
      `${JSON.stringify({ pid: process.pid, token: 'foreign', startedAt: 0 })}\n`,
    );
    await store.close();
    const current = JSON.parse(await readFile(store.lockFile, 'utf8')) as { token: string };
    assert.equal(current.token, 'foreign');
  });
});

test('并发 append 串行写入，JSONL 行不交错', async () => {
  await withRoot(async (root) => {
    const store = createJsonlStore({ root });
    await store.init();
    await Promise.all(
      Array.from({ length: 20 }, (_, index) => store.append('s1', [started(index + 1)])),
    );
    const events = await store.load('s1');
    assert.equal(events.length, 20);
    assert.equal(new Set(events.map((event) => event.seq)).size, 20);
    await store.close();
  });
});

test('非法会话 id 被拒绝，避免路径逃逸', async () => {
  await withRoot(async (root) => {
    const store = createJsonlStore({ root });
    await store.init();
    await assert.rejects(store.append('../evil', [created(1)]), /非法会话 id/);
    await store.close();
  });
});

test('插件注册 store，卸载时 flush 并释放锁', async () => {
  await withRoot(async (root) => {
    const harness = createHarness({
      harnessVersion: 'test',
      newId: (prefix) => `${prefix}-1`,
      logger: silentLogger,
    });
    const ctx = harness.createPluginContext({
      id: storePlugin.id,
      dataDir: root,
      logger: silentLogger,
    });
    await storePlugin.setup(ctx);
    harness.commitPlugin(storePlugin.id);

    const store = harness.registry.getStore();
    assert.ok(store instanceof JsonlSessionStore);
    await store.init();
    await store.append('s1', [created(1)]);

    await harness.revokePlugin(storePlugin.id);

    // 锁已释放：新的写者可以初始化并读到事件。
    const reopened = createJsonlStore({ root });
    await reopened.init();
    assert.equal((await reopened.load('s1')).length, 1);
    await reopened.close();
  });
});

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'once-store-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('load 的事件可直接交给内核重放，恢复会话历史', async () => {
  await withRoot(async (root) => {
    const store = createJsonlStore({ root });
    await store.init();
    await store.append('s1', [created(1), started(2), committed(3), finished(4)]);
    const events = await store.load('s1');
    await store.close();

    const harness = createHarness({
      harnessVersion: 'test',
      newId: (prefix) => `${prefix}-1`,
      logger: silentLogger,
    });
    const handle = await harness.replaySession(events, {});
    assert.equal(handle.id, 's1');
    assert.equal(handle.view().cwd, '/work');
    assert.equal(handle.view().status, 'idle');
    assert.equal(handle.view().messages.length, 2);
    assert.equal(handle.lastSeq(), 4);
  });
});
