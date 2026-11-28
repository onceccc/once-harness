import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, UsageError } from '../src/args.ts';

test('解析 chat 与公共选项', () => {
  assert.deepEqual(parseArgs(['chat', '--yes', '--model', 'mock/scripted', '--cwd', '/tmp']), {
    kind: 'chat',
    yes: true,
    model: 'mock/scripted',
    cwd: '/tmp',
  });
});

test('run 合并多个位置参数为任务文本', () => {
  assert.deepEqual(parseArgs(['run', '修复', '登录', '测试', '--yes']), {
    kind: 'run',
    task: '修复 登录 测试',
    yes: true,
  });
});

test('--model=value 形式等价', () => {
  const command = parseArgs(['run', 'x', '--model=mock/scripted']);
  assert.equal(command.kind, 'run');
  if (command.kind === 'run') assert.equal(command.model, 'mock/scripted');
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
});
