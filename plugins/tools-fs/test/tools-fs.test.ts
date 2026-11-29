import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger } from '@once/plugin-sdk';
import { currentPlatform } from '@once/platform';
import type { Tool, ToolContext, ToolResult } from '@once/plugin-sdk';
import fsPlugin, { createFileTools } from '@once/plugin-tools-fs';

const tools = createFileTools();
const ctx = (cwd: string): ToolContext => ({
  sessionId: 's1',
  callId: 'c1',
  cwd,
  signal: new AbortController().signal,
  log: silentLogger,
});

test('read_file 读取 UTF-8、按行截取、拒绝二进制/超大/逃逸', async () => {
  await withRoot(async (root) => {
    await writeFile(join(root, 'a.txt'), '你好\nworld\n');
    const read = tool('read_file');
    const full = await run(read, { path: 'a.txt' }, root);
    assert.equal(full.isError, undefined);
    assert.equal(full.content, '你好\nworld\n');

    const sliced = await run(read, { path: 'a.txt', offset: 2, limit: 1 }, root);
    assert.match(sliced.content, /^world/);
    assert.match(sliced.content, /共 2 行，已显示 2-2 行/);

    await writeFile(join(root, 'bin.dat'), Buffer.from([0x61, 0x00, 0x62]));
    const binary = await run(read, { path: 'bin.dat' }, root);
    assert.equal(binary.isError, true);
    assert.match(binary.content, /二进制/);

    const small = createFileTools({ maxFileBytes: 3 });
    const tooLarge = await run(
      small.find((item) => item.name === 'read_file') ?? read,
      { path: 'a.txt' },
      root,
    );
    assert.match(tooLarge.content, /文件过大/);

    const escape = await run(read, { path: '../outside.txt' }, root);
    assert.equal(escape.isError, true);
    assert.match(escape.content, /路径逃逸/);
  });
});

test('read_file 拒绝符号链接逃逸（Windows 跳过创建符号链接）', async () => {
  if (currentPlatform() === 'win32') return;
  await withRoot(async (root) => {
    const outside = await mkdtemp(join(tmpdir(), 'once-fs-outside-'));
    try {
      await writeFile(join(outside, 'secret.txt'), 'secret');
      await symlink(outside, join(root, 'link'));
      const result = await run(tool('read_file'), { path: 'link/secret.txt' }, root);
      assert.equal(result.isError, true);
      assert.match(result.content, /路径逃逸/);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

test('write_file 创建嵌套文件、保留 CRLF 与 BOM、提供 diff preview', async () => {
  await withRoot(async (root) => {
    const write = tool('write_file');
    const created = await run(write, { path: 'nested/new.txt', content: 'hello\n' }, root);
    assert.equal(created.isError, undefined);
    assert.equal(await readFile(join(root, 'nested', 'new.txt'), 'utf8'), 'hello\n');

    await writeFile(join(root, 'crlf.txt'), 'a\r\nb\r\n');
    const preview = await (write.preview?.(
      { path: 'crlf.txt', content: 'a\nc\n' },
      ctx(root),
    ) ?? Promise.resolve(undefined));
    assert.equal(preview?.title, '覆盖 crlf.txt');
    assert.match(preview?.diff ?? '', /-b/);
    assert.match(preview?.diff ?? '', /\+c/);

    await run(write, { path: 'crlf.txt', content: 'x\ny\n' }, root);
    assert.equal(await readFile(join(root, 'crlf.txt'), 'utf8'), 'x\r\ny\r\n');

    await writeFile(join(root, 'bom.txt'), '\uFEFFold');
    await run(write, { path: 'bom.txt', content: 'new' }, root);
    assert.equal(await readFile(join(root, 'bom.txt'), 'utf8'), '\uFEFFnew');

    const escape = await run(write, { path: '../evil.txt', content: 'x' }, root);
    assert.equal(escape.isError, true);
    assert.match(escape.content, /路径逃逸/);
  });
});

test('edit_file 唯一匹配、replace_all、EOL 保留与错误路径', async () => {
  await withRoot(async (root) => {
    const edit = tool('edit_file');
    await writeFile(join(root, 'a.txt'), 'a\r\nb\r\n');

    const one = await run(edit, { path: 'a.txt', old_string: 'a\nb', new_string: 'a\nc' }, root);
    assert.equal(one.isError, undefined);
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'a\r\nc\r\n');

    await writeFile(join(root, 'multi.txt'), 'x x');
    const ambiguous = await run(
      edit,
      { path: 'multi.txt', old_string: 'x', new_string: 'y' },
      root,
    );
    assert.equal(ambiguous.isError, true);
    assert.match(ambiguous.content, /匹配到 2 处/);

    await run(edit, { path: 'multi.txt', old_string: 'x', new_string: 'y', replace_all: true }, root);
    assert.equal(await readFile(join(root, 'multi.txt'), 'utf8'), 'y y');

    const missing = await run(
      edit,
      { path: 'multi.txt', old_string: 'zzz', new_string: 'q' },
      root,
    );
    assert.match(missing.content, /未找到/);

    const empty = await run(edit, { path: 'multi.txt', old_string: '', new_string: 'q' }, root);
    assert.match(empty.content, /不能为空/);
  });
});

test('glob 支持 **、任意深度文件名、跳过依赖目录与结果上限', async () => {
  await withRoot(async (root) => {
    await mkdir(join(root, 'src', 'nested'), { recursive: true });
    await mkdir(join(root, 'node_modules'), { recursive: true });
    await mkdir(join(root, '.git'), { recursive: true });
    await writeFile(join(root, 'src', 'a.ts'), '');
    await writeFile(join(root, 'src', 'b.js'), '');
    await writeFile(join(root, 'src', 'nested', 'c.ts'), '');
    await writeFile(join(root, 'node_modules', 'x.ts'), '');
    await writeFile(join(root, '.git', 'y.ts'), '');
    await writeFile(join(root, 'root.md'), '');

    const glob = tool('glob');
    const ts = await run(glob, { pattern: '**/*.ts' }, root);
    assert.deepEqual(ts.content.split('\n'), ['src/a.ts', 'src/nested/c.ts']);

    const md = await run(glob, { pattern: '*.md' }, root);
    assert.equal(md.content, 'root.md');

    const sub = await run(glob, { pattern: '*.ts', path: 'src' }, root);
    assert.deepEqual(sub.content.split('\n'), ['src/a.ts', 'src/nested/c.ts']);

    const limited = await run(glob, { pattern: '**/*.ts', max_results: 1 }, root);
    assert.match(limited.content, /结果已截断/);

    const escape = await run(glob, { pattern: '*', path: '..' }, root);
    assert.equal(escape.isError, true);
  });
});

test('grep 搜索行、glob 过滤、大小写与二进制跳过', async () => {
  await withRoot(async (root) => {
    await writeFile(join(root, 'a.ts'), 'const x = 1;\n// TODO: fix\n');
    await writeFile(join(root, 'b.js'), 'todo: js\n');
    await writeFile(join(root, 'bin.dat'), Buffer.from([0x54, 0x4f, 0x00, 0x44, 0x4f]));

    const grep = tool('grep');
    const all = await run(grep, { pattern: 'TODO' }, root);
    assert.match(all.content, /a\.ts:2: \/\/ TODO: fix/);
    assert.doesNotMatch(all.content, /bin\.dat/);

    const insens = await run(grep, { pattern: 'todo', case_sensitive: false }, root);
    assert.match(insens.content, /a\.ts:2:/);
    assert.match(insens.content, /b\.js:1:/);

    const filtered = await run(grep, { pattern: 'TODO', glob: '**/*.ts' }, root);
    assert.match(filtered.content, /a\.ts/);
    assert.doesNotMatch(filtered.content, /b\.js/);

    const invalid = await run(grep, { pattern: '[' }, root);
    assert.equal(invalid.isError, true);
    assert.match(invalid.content, /非法正则/);
  });
});

test('UTF-16 文件给出明确错误而不是二进制', async () => {
  await withRoot(async (root) => {
    await writeFile(join(root, 'utf16.txt'), Buffer.from([0xff, 0xfe, 0x61, 0x00]));
    const result = await run(tool('read_file'), { path: 'utf16.txt' }, root);
    assert.equal(result.isError, true);
    assert.match(result.content, /UTF-16/);
  });
});

test('glob 达到扫描上限后提前结束并标注', async () => {
  await withRoot(async (root) => {
    for (let index = 0; index < 6; index += 1) {
      await writeFile(join(root, `f${index}.txt`), 'x');
    }
    const capped = createFileTools({ maxScannedFiles: 3 });
    const glob = capped.find((item) => item.name === 'glob');
    assert.ok(glob);
    const result = await run(glob, { pattern: '*.txt' }, root);
    assert.match(result.content, /扫描已达上限 3 个条目/);
    assert.equal((result.data as { truncated?: boolean }).truncated, true);
  });
});

test('grep 拒绝超长正则，超长匹配行按 400 字符截断', async () => {
  await withRoot(async (root) => {
    const tooLong = await run(tool('grep'), { pattern: 'a'.repeat(501) }, root);
    assert.equal(tooLong.isError, true);
    assert.match(tooLong.content, /pattern 过长/);

    await writeFile(join(root, 'long.txt'), `${'x'.repeat(500)}needle`);
    const result = await run(tool('grep'), { pattern: 'needle' }, root);
    assert.match(result.content, /…/);
    assert.ok(!result.content.includes('x'.repeat(401)));
  });
});

test('工具注解正确，插件 setup 注册五个工具', async () => {
  const names = tools.map((item) => item.name).sort();
  assert.deepEqual(names, ['edit_file', 'glob', 'grep', 'read_file', 'write_file']);
  assert.equal(tool('read_file').annotations?.readOnly, true);
  assert.equal(tool('glob').annotations?.readOnly, true);
  assert.equal(tool('grep').annotations?.readOnly, true);
  assert.equal(tool('write_file').annotations?.readOnly, false);
  assert.equal(tool('edit_file').annotations?.readOnly, false);
  assert.equal(tool('write_file').annotations?.risk, 'medium');

  const { createHarness } = await import('@once/plugin-sdk');
  const harness = createHarness({
    harnessVersion: 'test',
    newId: (prefix) => `${prefix}-1`,
    logger: silentLogger,
  });
  const pluginCtx = harness.createPluginContext({
    id: fsPlugin.id,
    dataDir: '/tmp/tools-fs',
    logger: silentLogger,
  });
  await fsPlugin.setup(pluginCtx);
  harness.commitPlugin(fsPlugin.id);
  assert.equal(harness.registry.listTools().length, 5);
});

function tool(name: string): Tool {
  const found = tools.find((item) => item.name === name);
  if (!found) throw new Error(`缺少工具: ${name}`);
  return found;
}

async function run(tool: Tool, input: unknown, cwd: string): Promise<ToolResult> {
  return tool.execute(input, ctx(cwd));
}

async function withRoot(runTest: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'once-tools-fs-'));
  try {
    await runTest(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
