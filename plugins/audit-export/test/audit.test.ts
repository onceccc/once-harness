import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createEchoProvider,
  createHarness,
  silentLogger,
  type Harness,
} from '@once/plugin-sdk';
import auditPlugin, {
  AuditExporter,
  AUDIT_PLUGIN_ID,
  readAuditConfig,
  redactText,
  redactValue,
} from '@once/plugin-audit-export';

test('字段名与常见凭据形态都会脱敏，普通字段保留', () => {
  const redacted = redactValue({
    apiKey: 'sk-abcdefghijklmnopqrstuvwxyz',
    nested: { password: 'pw', maxInputTokens: 60000 },
    list: [{ access_token: 'tok' }],
    note: 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
    ok: 1,
  }) as Record<string, unknown>;
  assert.equal(redacted['apiKey'], '[redacted]');
  const nested = redacted['nested'] as Record<string, unknown>;
  assert.equal(nested['password'], '[redacted]');
  assert.equal(nested['maxInputTokens'], 60000);
  assert.equal((redacted['list'] as Array<Record<string, unknown>>)[0]?.['access_token'], '[redacted]');
  assert.match(String(redacted['note']), /\[redacted\]/);
  assert.ok(!String(redacted['note']).includes('abcdefghijklmnopqrstuvwxyz'));
  assert.equal(redacted['ok'], 1);

  const key = '-----BEGIN RSA PRIVATE KEY-----\nsecret\n-----END RSA PRIVATE KEY-----';
  assert.equal(redactText(key), '[redacted]');
  assert.equal(redactText('ghp_abcdefghijklmnopqrstuvwxyz'), '[redacted]');
  assert.equal(redactText('普通文本 hello'), '普通文本 hello');
});

test('配置默认关闭，非法值回退', () => {
  assert.deepEqual(readAuditConfig({}), {
    enabled: false,
    mode: 'redacted',
    dir: 'audit',
    includeTransient: false,
    redactPatterns: true,
  });
  assert.equal(readAuditConfig({ enabled: true, mode: 'metadata' }).mode, 'metadata');
  assert.equal(readAuditConfig({ enabled: 'yes' as unknown as boolean }).enabled, false);
  assert.equal(readAuditConfig({ mode: 'bogus' }).mode, 'redacted');
});

test('未启用时不创建审计目录', async () => {
  await withRoot(async (root) => {
    const harness = await setup(root, {});
    await runTurn(harness);
    await harness.revokePlugin(AUDIT_PLUGIN_ID);
    assert.deepEqual(await readdir(root), []);
  });
});

test('redacted 模式导出 durable 事件并脱敏，transient 默认不导出', async () => {
  await withRoot(async (root) => {
    const harness = await setup(root, { enabled: true });
    await runTurn(harness);
    await harness.revokePlugin(AUDIT_PLUGIN_ID);

    const records = await readAudit(root);
    const types = records.map((item) => item['type']);
    assert.ok(types.includes('session.created'));
    assert.ok(types.includes('turn.finished'));
    assert.ok(types.includes('message.committed'));
    assert.ok(!types.includes('text.delta'));
    assert.ok(records.some((item) => JSON.stringify(item).includes('echo:hello')));

    await withRoot(async (other) => {
      const transient = await setup(other, { enabled: true, includeTransient: true });
      await runTurn(transient);
      await transient.revokePlugin(AUDIT_PLUGIN_ID);
      const withDeltas = await readAudit(other);
      assert.ok(withDeltas.some((item) => item['type'] === 'text.delta'));
    });
  });
});

test('metadata 模式只写类型与计数，不写输入/输出内容', async () => {
  await withRoot(async (root) => {
    const harness = await setup(root, { enabled: true, mode: 'metadata' });
    await runTurn(harness);
    await harness.revokePlugin(AUDIT_PLUGIN_ID);

    const records = await readAudit(root);
    const message = records.find((item) => item['type'] === 'message.committed');
    assert.ok(message);
    assert.equal(message['role'], 'assistant');
    assert.equal(typeof message['blocks'], 'number');
    assert.ok(!records.some((item) => JSON.stringify(item).includes('echo:hello')));
    const finished = records.find((item) => item['type'] === 'turn.finished');
    assert.equal(finished?.['reason'], 'stop');
  });
});

test('写入失败只告警一次，不抛出也不阻塞关闭', async () => {
  await withRoot(async (root) => {
    const blocker = join(root, 'audit');
    await writeFile(blocker, 'not a dir');
    const messages: string[] = [];
    const exporter = new AuditExporter({
      dir: blocker,
      mode: 'redacted',
      includeTransient: false,
      redactPatterns: true,
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: (text: string) => messages.push(text),
        error: () => undefined,
      },
    });
    exporter.write({
      seq: 1,
      at: Date.now(),
      sessionId: 's',
      durable: true,
      type: 'session.created',
      cwd: root,
      model: 'test/model',
      harnessVersion: 'test',
      plugins: [],
    });
    exporter.write({
      seq: 2,
      at: Date.now(),
      sessionId: 's',
      durable: true,
      type: 'session.created',
      cwd: root,
      model: 'test/model',
      harnessVersion: 'test',
      plugins: [],
    });
    await exporter.close();
    assert.equal(messages.length, 1);
  });
});

async function setup(root: string, config: Record<string, unknown>): Promise<Harness> {
  let ids = 0;
  let time = 1_700_000_000_000;
  const harness = createHarness({
    harnessVersion: 'test',
    newId: (prefix) => `${prefix}-${++ids}`,
    now: () => ++time,
    logger: silentLogger,
  });
  const core = harness.createPluginContext({
    id: '@once/test-core',
    dataDir: root,
    config: {},
    logger: silentLogger,
  });
  core.registerProvider(createEchoProvider());
  harness.commitPlugin('@once/test-core');

  const ctx = harness.createPluginContext({
    id: AUDIT_PLUGIN_ID,
    dataDir: root,
    config: { ...config, dir: 'audit' },
    logger: silentLogger,
  });
  await auditPlugin.setup(ctx);
  harness.commitPlugin(AUDIT_PLUGIN_ID);
  return harness;
}

async function runTurn(harness: Harness): Promise<void> {
  const session = await harness.createSession({ cwd: '/work', model: 'test/model' });
  await session.run('hello');
}

async function readAudit(root: string): Promise<Array<Record<string, unknown>>> {
  const dir = join(root, 'audit');
  const files = await readdir(dir);
  const records: Array<Record<string, unknown>> = [];
  for (const file of files.sort()) {
    const text = await readFile(join(dir, file), 'utf8');
    for (const line of text.split('\n')) {
      if (line === '') continue;
      records.push(JSON.parse(line) as Record<string, unknown>);
    }
  }
  return records;
}

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'once-audit-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
