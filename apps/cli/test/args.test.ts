import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, UsageError } from '../src/args.ts';

test('解析 chat 与公共选项', () => {
  assert.deepEqual(parseArgs(['chat', '--yes', '--model', 'mock/scripted', '--cwd', '/tmp']), {
    kind: 'chat',
    yes: true,
    noConfig: false,
    plugins: [],
    model: 'mock/scripted',
    cwd: '/tmp',
  });
});

test('run 合并多个位置参数为任务文本', () => {
  assert.deepEqual(parseArgs(['run', '修复', '登录', '测试', '--yes']), {
    kind: 'run',
    task: '修复 登录 测试',
    yes: true,
    noConfig: false,
    plugins: [],
  });
});

test('--model=value 形式等价', () => {
  const command = parseArgs(['run', 'x', '--model=mock/scripted']);
  assert.equal(command.kind, 'run');
  if (command.kind === 'run') assert.equal(command.model, 'mock/scripted');
});

test('插件、数据目录、会话 id 与 no-config', () => {
  const command = parseArgs([
    'chat',
    '--no-config',
    '--data-dir=/tmp/once',
    '--session',
    'sess-1',
    '--plugin',
    './a',
    '--plugin=./b',
  ]);
  assert.equal(command.kind, 'chat');
  if (command.kind !== 'chat') return;
  assert.equal(command.noConfig, true);
  assert.equal(command.dataDir, '/tmp/once');
  assert.equal(command.sessionId, 'sess-1');
  assert.deepEqual(command.plugins, ['./a', './b']);
});

test('session list / resume', () => {
  assert.deepEqual(parseArgs(['session', 'list', '--no-config']), {
    kind: 'session-list',
    yes: false,
    noConfig: true,
    plugins: [],
  });

  const resume = parseArgs(['session', 'resume', 'sess-1', '继续', '修复']);
  assert.equal(resume.kind, 'session-resume');
  if (resume.kind !== 'session-resume') return;
  assert.equal(resume.resumeId, 'sess-1');
  assert.equal(resume.task, '继续 修复');
});

test('serve 解析端口与公共选项', () => {
  assert.deepEqual(parseArgs(['serve', '--port', '8080', '--no-config']), {
    kind: 'serve',
    port: 8080,
    yes: false,
    noConfig: true,
    plugins: [],
  });
  const ephemeral = parseArgs(['serve']);
  assert.equal(ephemeral.kind, 'serve');
  if (ephemeral.kind === 'serve') assert.equal(ephemeral.port, undefined);
});

test('attach 解析 URL 与 token', () => {
  assert.deepEqual(parseArgs(['attach', 'ws://127.0.0.1:9000', '--token', 'secret']), {
    kind: 'attach',
    url: 'ws://127.0.0.1:9000',
    token: 'secret',
    yes: false,
    noConfig: false,
    plugins: [],
  });
});

test('plugin 子命令与 --force', () => {
  assert.deepEqual(parseArgs(['plugin', 'list']), {
    kind: 'plugin',
    action: 'list',
    force: false,
    yes: false,
    noConfig: false,
    plugins: [],
  });
  assert.deepEqual(parseArgs(['plugin', 'add', 'pkg@1.0.0', '--force']), {
    kind: 'plugin',
    action: 'add',
    target: 'pkg@1.0.0',
    force: true,
    yes: false,
    noConfig: false,
    plugins: [],
  });
  const disable = parseArgs(['plugin', 'disable', '@once/plugin-tools-shell', '--force']);
  assert.equal(disable.kind, 'plugin');
  if (disable.kind === 'plugin') {
    assert.equal(disable.action, 'disable');
    assert.equal(disable.target, '@once/plugin-tools-shell');
    assert.equal(disable.force, true);
  }
});

test('keychain set/get/delete', () => {
  assert.deepEqual(parseArgs(['keychain', 'set', 'ANTHROPIC_API_KEY']), {
    kind: 'keychain',
    action: 'set',
    name: 'ANTHROPIC_API_KEY',
  });
  assert.equal(parseArgs(['keychain', 'get', 'OPENAI_API_KEY']).kind, 'keychain');
  assert.equal(parseArgs(['keychain', 'delete', 'OPENAI_API_KEY']).kind, 'keychain');
});

test('帮助与版本', () => {
  assert.equal(parseArgs(['--help']).kind, 'help');
  assert.equal(parseArgs(['-v']).kind, 'version');
  assert.equal(parseArgs([]).kind, 'help');
});

test('非法输入抛 UsageError', () => {
  assert.throws(() => parseArgs(['unknown']), UsageError);
  assert.throws(() => parseArgs(['run']), UsageError);
  assert.throws(() => parseArgs(['chat', 'extra']), UsageError);
  assert.throws(() => parseArgs(['chat', '--model']), UsageError);
  assert.throws(() => parseArgs(['chat', '--wat']), UsageError);
  assert.throws(() => parseArgs(['session']), UsageError);
  assert.throws(() => parseArgs(['session', 'resume']), UsageError);
  assert.throws(() => parseArgs(['session', 'list', 'extra']), UsageError);
  assert.throws(() => parseArgs(['chat', '--plugin=']), UsageError);
  assert.throws(() => parseArgs(['serve', 'extra']), UsageError);
  assert.throws(() => parseArgs(['serve', '--port', '70000']), UsageError);
  assert.throws(() => parseArgs(['serve', '--token', 'x']), UsageError);
  assert.throws(() => parseArgs(['attach']), UsageError);
  assert.throws(() => parseArgs(['attach', 'ws://x', '--port', '1']), UsageError);
  assert.throws(() => parseArgs(['attach', 'ws://x', 'extra']), UsageError);
  assert.throws(() => parseArgs(['plugin']), UsageError);
  assert.throws(() => parseArgs(['plugin', 'wat']), UsageError);
  assert.throws(() => parseArgs(['plugin', 'add']), UsageError);
  assert.throws(() => parseArgs(['plugin', 'list', 'extra']), UsageError);
  assert.throws(() => parseArgs(['plugin', 'enable', 'a', 'b']), UsageError);
  assert.throws(() => parseArgs(['plugin', 'enable', 'a', '--port', '1']), UsageError);
  assert.throws(() => parseArgs(['keychain']), UsageError);
  assert.throws(() => parseArgs(['keychain', 'wat', 'K']), UsageError);
  assert.throws(() => parseArgs(['keychain', 'set']), UsageError);
  assert.throws(() => parseArgs(['keychain', 'set', 'K', 'extra']), UsageError);
});
