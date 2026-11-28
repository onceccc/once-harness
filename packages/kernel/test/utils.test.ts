import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LIMITS, resolveLimits } from '@once/kernel';

test('非法与过小的限制被收敛到安全值，避免死循环或除零', () => {
  const limits = resolveLimits({
    maxSteps: 0,
    maxParallelTools: 0,
    maxToolOutputChars: -1,
    toolTimeoutMs: Number.NaN,
  });
  assert.equal(limits.maxSteps, 1);
  assert.equal(limits.maxParallelTools, 1);
  assert.equal(limits.maxToolOutputChars, 0);
  assert.equal(limits.toolTimeoutMs, DEFAULT_LIMITS.toolTimeoutMs);
});

test('未提供的限制使用默认值', () => {
  assert.deepEqual(resolveLimits(undefined), DEFAULT_LIMITS);
});
