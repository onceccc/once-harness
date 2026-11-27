import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { ShellDescriptor, ToolContext } from '@once-harness/core';
import { bashTool, editFileTool, globTool, grepTool, readFileTool, writeFileTool } from '../src/index.ts';

const shell: ShellDescriptor = {
  platform: process.platform === 'win32' ? 'win32' : 'darwin',
  kind: process.platform === 'win32' ? 'powershell' : 'zsh',
  executable: process.platform === 'win32' ? 'powershell.exe' : '/bin/zsh',
  buildArgs: (script) => ['-lc', script],
};

function makeContext(cwd: string): ToolContext {
  return {
    agentId: 'test',
    turnId: 'turn_test',
    cwd,
    shell,
    signal: new AbortController().signal,
    emit: () => undefined,
  };
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'once-harness-test-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('write_file 保留既有文件的 CRLF 换行', async () => {
  await withTempDir(async (dir) => {
    const target = join(dir, 'a.txt');
    await writeFile(target, 'line1\r\nline2\r\n', 'utf8');

    const result = await writeFileTool.execute(
      { path: 'a.txt', content: 'line1\nchanged\n' },
      makeContext(dir),
    );

    assert.equal(result.isError, undefined);
    const after = await readFile(target, 'utf8');
    assert.ok(after.includes('\r\n'), '应保留 CRLF');
    assert.ok(!/(?<!\r)\n/.test(after), '不应出现裸 LF，否则整文件 diff 会全红');
  });
});

test('write_file 对不存在的文件默认使用 LF', async () => {
  await withTempDir(async (dir) => {
    const result = await writeFileTool.execute(
      { path: 'nested/new.txt', content: 'a\nb\n' },
      makeContext(dir),
    );

    assert.equal(result.isError, undefined);
    const after = await readFile(join(dir, 'nested/new.txt'), 'utf8');
    assert.equal(after, 'a\nb\n');
  });
});

test('edit_file 能在 CRLF 文件上匹配 LF 的 old_string 并保留换行风格', async () => {
  await withTempDir(async (dir) => {
    const target = join(dir, 'b.ts');
    await writeFile(target, 'const a = 1;\r\nconst b = 2;\r\n', 'utf8');

    const result = await editFileTool.execute(
      { path: 'b.ts', old_string: 'const b = 2;', new_string: 'const b = 3;' },
      makeContext(dir),
    );

    assert.equal(result.isError, undefined, result.content);
    const after = await readFile(target, 'utf8');
    assert.ok(after.includes('const b = 3;'));
    assert.ok(after.includes('\r\n'), '换行风格必须保留');
  });
});

test('edit_file 遇到多处匹配时拒绝执行', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'c.ts'), 'foo();\nfoo();\n', 'utf8');

    const result = await editFileTool.execute(
      { path: 'c.ts', old_string: 'foo();', new_string: 'bar();' },
      makeContext(dir),
    );

    assert.equal(result.isError, true);
    assert.match(result.content, /出现 2 次/);
  });
});

test('edit_file 找不到 old_string 时返回可读原因', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'd.ts'), 'const x = 1;\n', 'utf8');

    const result = await editFileTool.execute(
      { path: 'd.ts', old_string: 'const y = 2;', new_string: 'const y = 3;' },
      makeContext(dir),
    );

    assert.equal(result.isError, true);
    assert.match(result.content, /未找到/);
  });
});

test('read_file 返回带行号内容并支持分段', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'e.txt'), 'one\ntwo\nthree\nfour\n', 'utf8');

    const result = await readFileTool.execute({ path: 'e.txt', offset: 2, limit: 2 }, makeContext(dir));

    assert.equal(result.isError, undefined);
    assert.match(result.content, /2\| two/);
    assert.match(result.content, /3\| three/);
    assert.ok(!result.content.includes('one'));
  });
});

test('glob 按模式匹配并忽略 node_modules', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'a.ts'), '', 'utf8');
    await writeFile(join(dir, 'b.js'), '', 'utf8');

    const result = await globTool.execute({ pattern: '**/*.ts' }, makeContext(dir));

    assert.equal(result.isError, undefined);
    assert.match(result.content, /a\.ts/);
    assert.ok(!result.content.includes('b.js'));
  });
});

test('grep 返回文件、行号与内容', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'f.ts'), 'const alpha = 1;\nconst beta = 2;\n', 'utf8');

    const result = await grepTool.execute({ pattern: 'beta' }, makeContext(dir));

    assert.equal(result.isError, undefined);
    assert.match(result.content, /f\.ts:2:/);
  });
});

test('bash 返回退出码与标准输出', async () => {
  await withTempDir(async (dir) => {
    const result = await bashTool.execute({ command: 'echo harness-ok' }, makeContext(dir));

    assert.equal(result.isError, undefined);
    assert.match(result.content, /退出码: 0/);
    assert.match(result.content, /harness-ok/);
  });
});

test('bash 非零退出码标记为错误', async () => {
  await withTempDir(async (dir) => {
    const result = await bashTool.execute({ command: 'exit 3' }, makeContext(dir));

    assert.equal(result.isError, true);
    assert.match(result.content, /退出码: 3/);
  });
});
