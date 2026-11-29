import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampSidebar,
  MAIN_MIN,
  parseSize,
  SIDEBAR_MIN,
  SPLITTER_SIZE,
} from '@once/plugin-ui-default';

test('侧栏宽度：默认值保留，过窄/过宽都夹取', () => {
  assert.equal(clampSidebar(288, 1440), 288);
  assert.equal(clampSidebar(100, 1440), SIDEBAR_MIN);
  assert.equal(clampSidebar(2000, 1440), 1440 - MAIN_MIN - SPLITTER_SIZE);
  assert.equal(clampSidebar(100, 500), SIDEBAR_MIN);
});

test('持久化尺寸解析：非法值按未设置处理', () => {
  assert.equal(parseSize('320'), 320);
  assert.equal(parseSize('320.6'), 320.6);
  for (const value of [null, '', 'abc', '0', '-5', 'Infinity', 'NaN']) {
    assert.equal(parseSize(value), undefined);
  }
});
