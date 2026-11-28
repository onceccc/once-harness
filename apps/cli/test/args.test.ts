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
});
