import test from 'node:test';
import assert from 'node:assert/strict';
import * as workbench from '@once/plugin-ui-default';

test('默认 UI 插件暴露稳定的 id 与 mount 入口', () => {
  assert.equal(workbench.id, '@once/plugin-ui-default');
  assert.equal(typeof workbench.mount, 'function');
});

test('默认 UI 插件导出纯展示辅助函数', () => {
  assert.equal(typeof workbench.sessionTitle, 'function');
  assert.equal(typeof workbench.clampSidebar, 'function');
  assert.equal(typeof workbench.renderMarkdown, 'function');
});
