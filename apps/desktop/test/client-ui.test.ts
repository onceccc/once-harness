import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_UI_PLUGINS,
  DEFAULT_WORKBENCH_ID,
  loadBuiltinWorkbench,
} from '@once/desktop/client';

test('内置 UI 插件白名单只包含默认 workbench', () => {
  assert.equal(DEFAULT_WORKBENCH_ID, '@once/plugin-ui-default');
  assert.deepEqual(
    BUILTIN_UI_PLUGINS.map((plugin) => plugin.id),
    ['@once/plugin-ui-default'],
  );
  assert.equal(BUILTIN_UI_PLUGINS[0]?.entry, 'dist/index.js');
});

test('未知 workbench id 在加载前被拒绝', async () => {
  await assert.rejects(
    () => loadBuiltinWorkbench('once.workbench.unknown'),
    /未知的内置 workbench/,
  );
});
