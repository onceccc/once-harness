import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHarness, silentLogger } from '@once/plugin-sdk';
import type { Tool, ToolContext, ToolResult } from '@once/plugin-sdk';
import shellPlugin, { createShellTools } from '@once/plugin-tools-shell';

const shell = createShellTools()[0];
if (!shell) throw new Error('缺少 shell 工具');

const ctx = (cwd: string): ToolContext => ({
  sessionId: 's1',
  callId: 'c1',
  cwd,
  signal: new AbortController().signal,
  log: silentLogger,
});

test('echo 成功执行并捕获 stdout', async () => {
  await withRoot(async (root) => {
    const result = await run(shell, { command: 'echo hello' }, root);
    assert.equal(result.isError, undefined);
    assert.match(result.content, /exit code: 0/);
    assert.match(result.content, /hello/);
    assert.match(result.content, /stderr: \(empty\)/);
  });
});

test('非零退出码标记错误但保留输出', async () => {
  await withRoot(async (root) => {
    const result = await run(shell, { command: 'node -e "process.exit(3)"' }, root);
    assert.equal(result.isError, true);
    assert.match(result.content, /exit code: 3/);
  });
});

test('捕获 stderr 与 UTF-8 输出', async () => {
  await withRoot(async (root) => {
    const stderr = await run(shell, { command: 'node -e "console.error(\'err-line\')"' }, root);
    assert.match(stderr.content, /stderr:\n.*err-line/s);

    const utf8 = await run(shell, { command: 'node -e "console.log(\'你好\')"' }, root);
    assert.match(utf8.content, /你好/);
  });
});

test('stdout 与 stderr 共享输出上限', async () => {
  await withRoot(async (root) => {
    const capped = createShellTools({ maxOutputChars: 120 })[0];
    assert.ok(capped);
    const result = await run(
      capped,
      {
        command:
          'node -e "process.stdout.write(\'a\'.repeat(100)); process.stderr.write(\'b\'.repeat(100))"',
      },
      root,
    );
    const count = (result.content.match(/[ab]/g) ?? []).length;
    assert.ok(count <= 120, `合计输出应不超过 120，实际 ${count}`);
    assert.match(result.content, /stdout\+stderr 合计/);
  });
});

test('多字节字符跨 chunk 不产生替换符', async () => {
  await withRoot(async (root) => {
    const large = createShellTools({ maxOutputChars: 400_000 })[0];
    assert.ok(large);
    const result = await run(
      large,
      { command: 'node -e "process.stdout.write(\'你\'.repeat(100000))"' },
      root,
    );
    assert.ok(!result.content.includes('\uFFFD'), '不应出现 U+FFFD');
    assert.ok(result.content.includes('你'));
  });
});

test('超时会终止命令并返回结构化错误', async () => {
  await withRoot(async (root) => {
    const started = Date.now();
    const result = await run(
      shell,
      { command: 'node -e "setTimeout(() => {}, 10000)"', timeout_ms: 100 },
      root,
    );
    assert.equal(result.isError, true);
    assert.match(result.content, /shell_timeout/);
    assert.match(result.content, /超时/);
    assert.ok(Date.now() - started < 5_000, '超时不应拖住工具');
  });
});

test('cwd 限制在工作目录内，支持子目录', async () => {
  await withRoot(async (root) => {
    await mkdir(join(root, 'sub'));
    const inside = await run(
      shell,
      { command: 'node -e "console.log(process.cwd())"', cwd: 'sub' },
      root,
    );
    assert.match(inside.content, /sub/);

    const escape = await run(shell, { command: 'echo x', cwd: '..' }, root);
    assert.equal(escape.isError, true);
    assert.match(escape.content, /路径逃逸/);
  });
});

test('输出超过上限时截断并标注', async () => {
  await withRoot(async (root) => {
    const limited = createShellTools({ maxOutputChars: 5 })[0];
    assert.ok(limited);
    const result = await run(limited, { command: 'echo 1234567890' }, root);
    assert.match(result.content, /12345/);
    assert.match(result.content, /输出已截断/);
  });
});

test('注解为写/高风险，插件 setup 注册 shell', async () => {
  assert.equal(shell.annotations?.readOnly, false);
  assert.equal(shell.annotations?.risk, 'high');

  const harness = createHarness({
    harnessVersion: 'test',
    newId: (prefix) => `${prefix}-1`,
    logger: silentLogger,
  });
  const pluginCtx = harness.createPluginContext({
    id: shellPlugin.id,
    dataDir: '/tmp/tools-shell',
    logger: silentLogger,
  });
  await shellPlugin.setup(pluginCtx);
  harness.commitPlugin(shellPlugin.id);
  assert.equal(harness.registry.listTools()[0]?.name, 'shell');
});

async function run(tool: Tool, input: unknown, cwd: string): Promise<ToolResult> {
  return tool.execute(input, ctx(cwd));
}

async function withRoot(runTest: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'once-tools-shell-'));
  try {
    await runTest(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
