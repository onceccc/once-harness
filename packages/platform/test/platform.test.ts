import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  applyEol,
  buildChildEnv,
  detectEol,
  detectShell,
  isInside,
  killTree,
  resolveToolPath,
  toLf,
  toPosixPath,
  wrapForUtf8,
} from '../src/index.ts';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'oh-platform-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* ---------------- Shell 探测 ---------------- */

test('darwin 使用 zsh 登录模式', () => {
  const shell = detectShell({ platform: 'darwin', env: {} });
  assert.equal(shell.kind, 'zsh');
  assert.equal(shell.executable, '/bin/zsh');
  // -lc 而非 -c：需要加载用户 profile 才能拿到真实 PATH
  assert.deepEqual(shell.buildArgs('echo hi'), ['-lc', 'echo hi']);
});

test('win32 优先探测 pwsh', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'pwsh'), '', 'utf8');

    const shell = detectShell({ platform: 'win32', env: { PATH: dir } });
    assert.equal(shell.kind, 'pwsh');
    assert.equal(shell.executable, join(dir, 'pwsh'));
    assert.deepEqual(shell.buildArgs('dir'), ['-NoProfile', '-NonInteractive', '-Command', 'dir']);
  });
});

test('win32 缺少 pwsh 时回退到 powershell.exe', () => {
  const shell = detectShell({ platform: 'win32', env: { PATH: '' } });
  assert.equal(shell.kind, 'powershell');
  assert.equal(shell.executable, 'powershell.exe');
});

test('win32 下能找到 .exe 后缀的可执行文件', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'pwsh.exe'), '', 'utf8');

    const shell = detectShell({ platform: 'win32', env: { PATH: dir } });
    assert.equal(shell.kind, 'pwsh');
    assert.ok(shell.executable.endsWith('.exe'));
  });
});

/* ---------------- 路径 ---------------- */

test('win32 路径比较不区分大小写', () => {
  assert.equal(isInside('C:\\Repo', 'c:\\repo\\src\\a.ts', 'win32'), true);
  assert.equal(isInside('c:\\repo', 'C:\\Repo\\a.ts', 'win32'), true);
});

test('win32 下同名前缀目录不算越界内', () => {
  // 这是最容易写错的边界：C:\Repo-evil 并不是 C:\Repo 的子目录
  assert.equal(isInside('C:\\Repo', 'C:\\Repo-evil\\a.ts', 'win32'), false);
});

test('darwin 路径匹配正常且拒绝同名前缀', () => {
  assert.equal(isInside('/repo', '/repo/src/a.ts', 'darwin'), true);
  assert.equal(isInside('/repo', '/repo', 'darwin'), true);
  assert.equal(isInside('/repo', '/repo-evil/a.ts', 'darwin'), false);
  assert.equal(isInside('/repo', '/other/a.ts', 'darwin'), false);
});

test('越界路径会被拒绝', () => {
  // 显式指定平台，否则在 Windows 上 '/repo' 会被解析成 'D:\\repo'，断言必然失败
  assert.throws(
    () => resolveToolPath('../evil.txt', { cwd: '/repo', restrictToCwd: true, platform: 'darwin' }),
    /越界/,
  );
  assert.equal(
    resolveToolPath('src/a.ts', { cwd: '/repo', restrictToCwd: true, platform: 'darwin' }),
    '/repo/src/a.ts',
  );
});

test('对外路径统一为正斜杠', () => {
  assert.equal(toPosixPath('C:\\Repo\\src\\a.ts', 'win32'), 'C:/Repo/src/a.ts');
  assert.equal(toPosixPath('/repo/src/a.ts', 'darwin'), '/repo/src/a.ts');
});

/* ---------------- 换行 ---------------- */

test('识别并保留 CRLF 与 LF', () => {
  assert.equal(detectEol('a\r\nb'), '\r\n');
  assert.equal(detectEol('a\nb'), '\n');
  assert.equal(detectEol('a\r\nb\nc'), '\r\n');
  assert.equal(detectEol('no newline'), '\n');
});

test('CRLF 文件归一为 LF 后可无损还原', () => {
  const original = 'line1\r\nline2\r\n';
  const normalized = toLf(original);
  assert.equal(normalized, 'line1\nline2\n');
  assert.equal(applyEol(normalized, '\r\n'), original);
  assert.equal(applyEol(normalized, '\n'), normalized);
});

/* ---------------- 编码 ---------------- */

test('win32 下为 Windows PowerShell 注入 UTF-8 输出设置', () => {
  const wrapped = wrapForUtf8('dir', 'powershell', 'win32');
  assert.ok(wrapped.startsWith('[Console]::OutputEncoding'));
  assert.ok(wrapped.endsWith('dir'));
});

test('pwsh 不做编码包装（默认 UTF-8，包装会导致 stdout 丢失）', () => {
  // 这条来自真实 CI 失败：包装后 bash 工具的 stdout 完全为空
  assert.equal(wrapForUtf8('dir', 'pwsh', 'win32'), 'dir');
});

test('win32 下为 cmd 注入代码页切换', () => {
  const wrapped = wrapForUtf8('dir', 'cmd', 'win32');
  assert.ok(wrapped.startsWith('chcp 65001'));
  assert.ok(wrapped.endsWith('dir'));
});

test('非 win32 平台不改写脚本', () => {
  assert.equal(wrapForUtf8('ls -la', 'zsh', 'darwin'), 'ls -la');
  assert.equal(wrapForUtf8('ls -la', 'bash', 'linux'), 'ls -la');
});

test('子进程环境强制 UTF-8', () => {
  const env = buildChildEnv();
  assert.equal(env.PYTHONIOENCODING, 'utf-8');
  assert.equal(env.PYTHONUTF8, '1');
});

/* ---------------- 进程终止 ---------------- */

test('无效 pid 直接返回 false', () => {
  assert.equal(killTree(0), false);
  assert.equal(killTree(-5), false);
  assert.equal(killTree(Number.NaN), false);
});

test('注入 win32 平台时不会抛错', () => {
  // 非 Windows 环境缺少 taskkill，这里只验证分支不会崩溃；
  // 「是否真的杀干净」只能在 Windows 上确认。
  assert.doesNotThrow(() => killTree(999_999, { platform: 'win32' }));
});
