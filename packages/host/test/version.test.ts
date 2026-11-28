import test from 'node:test';
import assert from 'node:assert/strict';
import { satisfiesVersion } from '@once/host';

test('比较器与 AND 组合', () => {
  assert.equal(satisfiesVersion('1.5.0', '>=1.0.0 <2.0.0'), true);
  assert.equal(satisfiesVersion('2.0.0', '>=1.0.0 <2.0.0'), false);
  assert.equal(satisfiesVersion('1.0.0', '>=1.0.0 <2.0.0'), true);
  assert.equal(satisfiesVersion('0.0.0', '>=0.0.0 <1.0.0'), true);
  assert.equal(satisfiesVersion('1.2.3', '=1.2.3'), true);
  assert.equal(satisfiesVersion('1.2.4', '1.2.3'), false);
});

test('caret 与 tilde', () => {
  assert.equal(satisfiesVersion('1.9.0', '^1.2.3'), true);
  assert.equal(satisfiesVersion('2.0.0', '^1.2.3'), false);
  assert.equal(satisfiesVersion('0.2.9', '^0.2.3'), true);
  assert.equal(satisfiesVersion('0.3.0', '^0.2.3'), false);
  assert.equal(satisfiesVersion('0.0.4', '^0.0.3'), false);
  assert.equal(satisfiesVersion('1.2.9', '~1.2.3'), true);
  assert.equal(satisfiesVersion('1.3.0', '~1.2.3'), false);
});

test('OR、通配与非法输入', () => {
  assert.equal(satisfiesVersion('2.1.0', '1.x || >=2.0.0'), true);
  assert.equal(satisfiesVersion('1.0.0', '*'), true);
  assert.equal(satisfiesVersion('1.0.0', ''), true);
  assert.equal(satisfiesVersion('bad', '>=1.0.0'), false);
  assert.equal(satisfiesVersion('1.0.0', '>=bad'), false);
});
