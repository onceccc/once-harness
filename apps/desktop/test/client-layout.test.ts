import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampSessions,
  clampSidebar,
  MAIN_MIN,
  parseSize,
  PLUGINS_MIN,
  SESSIONS_MIN,
  SIDEBAR_MIN,
  SPLITTER_SIZE,
} from '@once/desktop/client';

test('侧栏宽度：默认值保留，过窄/过宽都夹取', () => {
  assert.equal(clampSidebar(288, 1440), 288);
  assert.equal(clampSidebar(100, 1440), SIDEBAR_MIN);
  assert.equal(clampSidebar(2000, 1440), 1440 - MAIN_MIN - SPLITTER_SIZE);
  assert.equal(clampSidebar(100, 500), SIDEBAR_MIN);
});

test('会话面板高度：两端都保留最小可见区域', () => {
  assert.equal(clampSessions(300, 800), 300);
  assert.equal(clampSessions(10, 800), SESSIONS_MIN);
  assert.equal(clampSessions(900, 800), 800 - PLUGINS_MIN);
  assert.equal(clampSessions(10, 100), SESSIONS_MIN);
});

test('持久化尺寸解析：非法值按未设置处理', () => {
  assert.equal(parseSize('320'), 320);
  assert.equal(parseSize('320.6'), 320.6);
  for (const value of [null, '', 'abc', '0', '-5', 'Infinity', 'NaN']) {
    assert.equal(parseSize(value), undefined);
  }
});
