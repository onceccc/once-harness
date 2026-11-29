import test from 'node:test';
import assert from 'node:assert/strict';
import {
  currentPlatform,
  keychainDelete,
  keychainGet,
  keychainSet,
  KeychainError,
  type CommandRunner,
} from '@once/platform';

interface Call {
  file: string;
  args: readonly string[];
  input?: string;
}

/** 模拟 macOS security：写入命令经 stdin（-i），读取走 argv。 */
function fakeDarwin(): { runner: CommandRunner; calls: Call[] } {
  const calls: Call[] = [];
  let stored: string | undefined;
  const runner: CommandRunner = async (file, args, input) => {
    calls.push({ file, args: [...args], ...(input !== undefined ? { input } : {}) });
    if (file !== 'security') throw new Error(`unexpected file: ${file}`);
    if (args[0] === 'find-generic-password') {
      return stored === undefined
        ? { code: 44, stdout: '', stderr: '' }
        : { code: 0, stdout: `${stored}\n`, stderr: '' };
    }
    if (args[0] === '-i') {
      stored = parseSecurityWrite(input ?? '');
      return { code: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'delete-generic-password') {
      const had = stored !== undefined;
      stored = undefined;
      return { code: had ? 0 : 44, stdout: '', stderr: '' };
    }
    throw new Error(`unexpected security args: ${args.join(' ')}`);
  };
  return { runner, calls };
}

function parseSecurityWrite(line: string): string {
  const match = /-w "((?:[^"\\]|\\.)*)"/.exec(line);
  if (!match) throw new Error('缺少 -w');
  return (match[1] ?? '').replace(/\\(["\\])/g, '$1');
}

/** 模拟 Windows：powershell 从 stdin 读脚本，PasswordVault 存取。 */
function fakeWindows(): { runner: CommandRunner; calls: Call[] } {
  const calls: Call[] = [];
  let stored: string | undefined;
  const runner: CommandRunner = async (file, args, input) => {
    calls.push({ file, args: [...args], ...(input !== undefined ? { input } : {}) });
    // CI 上 PATHEXT 解析出的是 powershell.EXE，大小写不敏感。
    const lower = file.toLowerCase();
    if (!lower.endsWith('powershell.exe') && !lower.endsWith('pwsh.exe')) {
      throw new Error(`unexpected file: ${file}`);
    }
    const script = input ?? '';
    if (script.includes('FromBase64String')) {
      const encoded = /FromBase64String\('([^']*)'\)/.exec(script)?.[1] ?? '';
      stored = Buffer.from(encoded, 'base64').toString('utf8');
      return { code: 0, stdout: 'ok', stderr: '' };
    }
    if (script.includes('Remove($vault.Retrieve')) {
      const had = stored !== undefined;
      stored = undefined;
      return had ? { code: 0, stdout: 'ok', stderr: '' } : { code: 3, stdout: '', stderr: '' };
    }
    if (script.includes('Out.Write($cred.Password)')) {
      return stored === undefined
        ? { code: 3, stdout: '', stderr: '' }
        : { code: 0, stdout: stored, stderr: '' };
    }
    throw new Error('unexpected powershell script');
  };
  return { runner, calls };
}

test('macOS 写入走 security -i 的 stdin，密钥不出现在进程参数', async () => {
  const { runner, calls } = fakeDarwin();
  const secret = 'sk-"quoted"\\slash $HOME';
  await keychainSet('TEST_KEY', secret, { platform: 'darwin', runner });
  assert.equal(await keychainGet('TEST_KEY', { platform: 'darwin', runner }), secret);

  const write = calls.find((call) => call.args[0] === '-i');
  assert.ok(write?.input?.includes('add-generic-password'));
  for (const call of calls) {
    assert.ok(!call.args.some((arg) => arg.includes(secret)), '密钥不应出现在 argv');
  }

  assert.equal(await keychainDelete('TEST_KEY', { platform: 'darwin', runner }), true);
  assert.equal(await keychainGet('TEST_KEY', { platform: 'darwin', runner }), undefined);
  assert.equal(await keychainDelete('TEST_KEY', { platform: 'darwin', runner }), false);
});

test('macOS 写入后回读不一致时报错', async () => {
  const runner: CommandRunner = async (_file, args) => {
    if (args[0] === '-i') return { code: 0, stdout: '', stderr: '' };
    if (args[0] === 'find-generic-password') return { code: 0, stdout: 'other\n', stderr: '' };
    throw new Error('unexpected');
  };
  await assert.rejects(
    keychainSet('K', 'value', { platform: 'darwin', runner }),
    /校验失败/,
  );
});

test('Windows 用 PasswordVault，密钥以 base64 走 stdin 而非参数', async () => {
  const { runner, calls } = fakeWindows();
  const secret = 'sk-test-AbC-123';
  await keychainSet('TEST_KEY', secret, { platform: 'win32', runner });
  assert.equal(await keychainGet('TEST_KEY', { platform: 'win32', runner }), secret);

  const base64 = Buffer.from(secret, 'utf8').toString('base64');
  const write = calls.find((call) => call.input?.includes('FromBase64String'));
  assert.ok(write?.input?.includes(base64));
  for (const call of calls) {
    assert.ok(!call.args.some((arg) => arg.includes(secret)), '密钥不应出现在 argv');
    assert.ok(!call.args.some((arg) => arg.includes(base64)), 'base64 也不应出现在 argv');
  }
  assert.ok(!write?.input?.includes(secret), '脚本里只出现 base64');

  assert.equal(await keychainDelete('TEST_KEY', { platform: 'win32', runner }), true);
  assert.equal(await keychainGet('TEST_KEY', { platform: 'win32', runner }), undefined);
  assert.equal(await keychainDelete('TEST_KEY', { platform: 'win32', runner }), false);
});

test('非法条目名、空值、换行与不支持平台都结构化报错', async () => {
  const { runner } = fakeDarwin();
  const options = { platform: 'darwin' as const, runner };
  await assert.rejects(keychainGet('bad name', options), KeychainError);
  await assert.rejects(keychainSet('bad/name', 'x', options), KeychainError);
  await assert.rejects(keychainSet('OK', '', options), /不能为空/);
  await assert.rejects(keychainSet('OK', 'a\nb', options), /ASCII/);
  await assert.rejects(keychainSet('OK', '秘钥', options), /ASCII/);
  await assert.rejects(keychainGet('OK', { platform: 'other', runner }), /不支持/);
});

test('真实系统钥匙串往返（macOS / Windows）', async () => {
  const platform = currentPlatform();
  if (platform !== 'darwin' && platform !== 'win32') return;
  const name = `once-test-${Date.now()}-${process.pid}`;
  const first = 'once-secret-"quoted"\\value';
  const second = 'rotated-"quoted"\\value-42';
  try {
    await keychainSet(name, first);
    assert.equal(await keychainGet(name), first);
    await keychainSet(name, second);
    assert.equal(await keychainGet(name), second);
    assert.equal(await keychainDelete(name), true);
    assert.equal(await keychainGet(name), undefined);
  } finally {
    await keychainDelete(name).catch(() => {});
  }
});
