import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildShellInvocation,
  detectShell,
  findExecutable,
  utf8ShellCommand,
} from '@once/platform';

test('macOS 优先使用有效的 SHELL 环境变量', () => {
  const shell = detectShell({
    platform: 'darwin',
    env: { SHELL: '/bin/zsh' },
    isFile: (path) => path === '/bin/zsh',
  });
  assert.equal(shell.kind, 'zsh');
  assert.equal(shell.path, '/bin/zsh');
  assert.deepEqual(shell.args('echo hi'), ['-lc', 'echo hi']);
});

test('macOS 在 SHELL 不可用时回退 zsh → bash → sh', () => {
  const bash = detectShell({
    platform: 'darwin',
    env: { SHELL: '/bin/fish' },
    isFile: (path) => path === '/bin/bash',
  });
  assert.equal(bash.kind, 'bash');
  assert.equal(bash.path, '/bin/bash');

  const onlyCustomZsh = detectShell({
    platform: 'darwin',
    env: { PATH: '/custom/bin' },
    isFile: (path) => path === '/custom/bin/zsh',
  });
  assert.equal(onlyCustomZsh.kind, 'zsh');
  assert.equal(onlyCustomZsh.path, '/custom/bin/zsh');

  const fallback = detectShell({ platform: 'darwin', env: {}, isFile: () => false });
  assert.equal(fallback.kind, 'sh');
  assert.equal(fallback.path, '/bin/sh');
});

test('Windows 优先 pwsh，其次 powershell，最后 cmd', () => {
  const pwsh = detectShell({
    platform: 'win32',
    env: { PATH: 'C:\\Tools\\PowerShell' },
    isFile: (path) => path.toLowerCase() === 'c:\\tools\\powershell\\pwsh.exe',
  });
  assert.equal(pwsh.kind, 'pwsh');
  assert.match(pwsh.path.toLowerCase(), /pwsh\.exe$/);
  assert.deepEqual(pwsh.args('Get-ChildItem'), ['-NoProfile', '-Command', 'Get-ChildItem']);

  const powershell = detectShell({
    platform: 'win32',
    env: { PATH: 'C:\\Windows\\System32' },
    isFile: (path) => path.toLowerCase() === 'c:\\windows\\system32\\powershell.exe',
  });
  assert.equal(powershell.kind, 'powershell');

  const cmd = detectShell({ platform: 'win32', env: { PATH: '' }, isFile: () => false });
  assert.equal(cmd.kind, 'cmd');
  assert.equal(cmd.path, 'cmd.exe');
  assert.deepEqual(cmd.args('dir'), ['/d', '/s', '/c', 'dir']);
});

test('findExecutable 遵循 PATH 与 PATHEXT', () => {
  const found = findExecutable(
    'pwsh',
    { PATH: 'C:\\A;C:\\B', PATHEXT: '.EXE;.CMD' },
    (path) => path.toLowerCase() === 'c:\\b\\pwsh.exe',
    'win32',
  );
  assert.match(found?.toLowerCase() ?? '', /c:\\b\\pwsh\.exe$/);

  const posix = findExecutable(
    'zsh',
    { PATH: '/opt/bin:/usr/local/bin' },
    (path) => path === '/usr/local/bin/zsh',
    'darwin',
  );
  assert.equal(posix, '/usr/local/bin/zsh');
});

test('UTF-8 命令前缀只作用于 Windows shell', () => {
  const posix = detectShell({
    platform: 'darwin',
    env: { SHELL: '/bin/zsh' },
    isFile: () => true,
  });
  assert.equal(utf8ShellCommand(posix, 'echo hi'), 'echo hi');
  assert.deepEqual(buildShellInvocation(posix, 'echo hi'), {
    path: '/bin/zsh',
    args: ['-lc', 'echo hi'],
    command: 'echo hi',
  });

  const cmd = detectShell({ platform: 'win32', env: { PATH: '' }, isFile: () => false });
  const cmdInvocation = buildShellInvocation(cmd, 'dir');
  assert.equal(cmdInvocation.command, 'chcp 65001 >NUL & dir');
  assert.deepEqual(cmdInvocation.args, ['/d', '/s', '/c', 'chcp 65001 >NUL & dir']);
  assert.equal(buildShellInvocation(cmd, 'dir', { utf8: false }).command, 'dir');

  const powershell = detectShell({
    platform: 'win32',
    env: { PATH: 'C:\\Windows\\System32' },
    isFile: (path) => path.toLowerCase().endsWith('powershell.exe'),
  });
  const psInvocation = buildShellInvocation(powershell, 'dir');
  assert.match(psInvocation.command, /\[Console\]::OutputEncoding/);
  assert.match(psInvocation.command, /dir$/);
});
