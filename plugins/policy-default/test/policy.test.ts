import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, silentLogger } from '@once/plugin-sdk';
import type { Decision, ToolCall, ToolSpec } from '@once/plugin-sdk';
import policyPlugin, { isDangerousCommand, type PolicyMode } from '@once/plugin-policy-default';

const hookCtx = { sessionId: 's1', log: silentLogger };

test('只读放行，写入询问，破坏性直接拒绝', async () => {
  const harness = await load('ask');
  assert.equal((await decide(harness, tool('read_file', { readOnly: true }))).action, 'allow');
  assert.equal((await decide(harness, tool('write_file', { readOnly: false }))).action, 'ask');
  assert.equal((await decide(harness, tool('nuke', { destructive: true }))).action, 'deny');
});

test('高危命令在 ask/allow/deny 三种模式下都拒绝', async () => {
  for (const mode of ['ask', 'allow', 'deny'] as const) {
    const harness = await load(mode);
    const shellTool = tool('shell', { readOnly: false, risk: 'high' });
    const danger = await decide(harness, shellTool, {
      id: 'c1',
      name: 'shell',
      input: { command: 'rm -rf /' },
    });
    assert.equal(danger.action, 'deny');
    assert.match(danger.action === 'deny' ? danger.reason : '', /高危命令/);

    const safe = await decide(harness, shellTool, {
      id: 'c2',
      name: 'shell',
      input: { command: 'echo hi' },
    });
    if (mode === 'allow') assert.equal(safe.action, 'allow');
    if (mode === 'ask') assert.equal(safe.action, 'ask');
    if (mode === 'deny') assert.equal(safe.action, 'deny');
  }
});

test('会话级授权只对同一工具生效，且需要 approval.allowed', async () => {
  const harness = await load('ask');
  const writer = tool('write_file', { readOnly: false });
  const call: ToolCall = { id: 'c1', name: 'write_file', input: {} };

  await harness.hooks.run(
    'approval.resolved',
    { call, tool: writer, approval: { allowed: true, scope: 'session' } },
    hookCtx,
  );
  assert.equal((await decide(harness, writer, call)).action, 'allow');
  assert.equal((await decide(harness, tool('edit_file', { readOnly: false }))).action, 'ask');
  assert.equal((await decide(harness, writer, call, 's2')).action, 'ask');

  const deniedHarness = await load('ask');
  await deniedHarness.hooks.run(
    'approval.resolved',
    { call, tool: writer, approval: { allowed: false, scope: 'session' } },
    hookCtx,
  );
  assert.equal((await decide(deniedHarness, writer, call)).action, 'ask');
});

test('模式 allow / deny 与只读优先级', async () => {
  const allow = await load('allow');
  assert.equal((await decide(allow, tool('write_file', { readOnly: false }))).action, 'allow');
  assert.equal((await decide(allow, tool('read_file', { readOnly: true }))).action, 'allow');

  const deny = await load('deny');
  assert.equal((await decide(deny, tool('write_file', { readOnly: false }))).action, 'deny');
  assert.equal((await decide(deny, tool('read_file', { readOnly: true }))).action, 'allow');
});

test('高危模式表覆盖常见危险命令，普通命令不误伤', () => {
  for (const command of [
    'rm -rf /',
    'rm -fr ~',
    'mkfs.ext4 /dev/sda1',
    'shutdown -h now',
    'format C: /q',
    'del /f /s /q C:\\data',
    'dd if=/dev/zero of=/dev/sda',
  ]) {
    assert.ok(isDangerousCommand(command), command);
  }
  for (const command of ['rm -rf build', 'echo rm -rf /tmp/x', 'npm test']) {
    assert.equal(isDangerousCommand(command), undefined, command);
  }
});

test('rm 规则的分词语义：多段标志、组合短选项与路径变体', () => {
  for (const command of [
    'rm -r -f /',
    'rm -f -r ~',
    'rm -Rf /',
    'sudo rm -rf /',
    'rm   -rf   /  ',
    'rm -rf --no-preserve-root /',
  ]) {
    assert.ok(isDangerousCommand(command), command);
  }
  for (const command of ['rm /', 'rm -r /tmp/x', 'rm --verbose /tmp/x']) {
    assert.equal(isDangerousCommand(command), undefined, command);
  }
});

test('病态输入不触发正则回溯', () => {
  const started = Date.now();
  for (const evil of [`rm -${'a'.repeat(3900)}`, '/'.repeat(4000), '.'.repeat(3900) + '/']) {
    assert.equal(isDangerousCommand(evil), undefined);
  }
  assert.ok(Date.now() - started < 200, '策略判定不应出现回溯爆炸');
});

test('插件加载后不注册工具，只注册钩子', async () => {
  const harness = await load('ask');
  assert.deepEqual(harness.registry.listTools(), []);
});

async function load(mode?: PolicyMode) {
  const harness = createHarness({
    harnessVersion: 'test',
    newId: (prefix) => `${prefix}-1`,
    logger: silentLogger,
  });
  const ctx = harness.createPluginContext({
    id: policyPlugin.id,
    dataDir: '/tmp/policy',
    config: mode ? { mode } : {},
    logger: silentLogger,
  });
  await policyPlugin.setup(ctx);
  harness.commitPlugin(policyPlugin.id);
  return harness;
}

function tool(name: string, annotations: ToolSpec['annotations']): ToolSpec {
  return { name, description: '', inputSchema: { type: 'object' }, annotations };
}

async function decide(
  harness: Awaited<ReturnType<typeof load>>,
  spec: ToolSpec,
  call: ToolCall = { id: 'c1', name: spec.name, input: {} },
  sessionId = 's1',
): Promise<Decision> {
  const outcome = await harness.hooks.decideToolBefore(
    { call, tool: spec },
    { sessionId, log: silentLogger },
  );
  return outcome.decision;
}
