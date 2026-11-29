import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UiPluginConfigField } from '@once/ui-sdk';
import {
  EMPTY_CATALOG,
  loadPluginCatalog,
  readPluginSettings,
  savePluginSettings,
  type PluginCatalog,
} from '@once/desktop';

const ID = '@once/plugin-test';
const FIELDS: UiPluginConfigField[] = [
  {
    key: 'mode',
    label: '模式',
    type: 'select',
    options: [
      { value: 'ask', label: '询问' },
      { value: 'allow', label: '允许' },
    ],
  },
  { key: 'limit', label: '上限', type: 'number' },
  { key: 'enabled', label: '开关', type: 'boolean' },
  { key: 'root', label: '目录', type: 'string' },
  { key: 'args', label: '参数', type: 'json' },
];
const CATALOG: PluginCatalog = { docs: { [ID]: '# test' }, plugins: { [ID]: { config: FIELDS } } };

test('目录只收 README 与声明了配置项的插件', async () => {
  const root = await mkdtemp(join(tmpdir(), 'once-plugin-catalog-'));
  try {
    const docsDir = join(root, 'plugin-docs');
    await mkdir(docsDir, { recursive: true });
    await writeFile(
      join(docsDir, 'plugin-docs.json'),
      JSON.stringify({
        docs: { [ID]: '# readme' },
        plugins: {
          [ID]: { config: [...FIELDS, { key: '', label: '', type: 'nope' }] },
          '@once/plugin-nofields': { config: [] },
          '@once/plugin-bad': 'nope',
        },
      }),
    );
    const catalog = await loadPluginCatalog(root);
    assert.deepEqual(Object.keys(catalog.docs), [ID]);
    assert.deepEqual(Object.keys(catalog.plugins), [ID]);
    assert.equal(catalog.plugins[ID]?.config?.length, FIELDS.length);

    const missing = await loadPluginCatalog(join(root, 'nowhere'));
    assert.deepEqual(missing, EMPTY_CATALOG);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('读取只返回已声明字段，未声明字段不暴露', async () => {
  const root = await mkdtemp(join(tmpdir(), 'once-plugin-read-'));
  const configPath = join(root, 'config.json');
  try {
    await writeFile(
      configPath,
      JSON.stringify({
        pluginsConfig: { [ID]: { mode: 'allow', apiKey: '${keychain:SECRET}', extra: 1 } },
      }),
    );
    const values = await readPluginSettings(configPath, CATALOG, ID);
    assert.deepEqual(values, { mode: 'allow' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('保存按类型合并，保留未声明字段，空字符串删除键', async () => {
  const root = await mkdtemp(join(tmpdir(), 'once-plugin-save-'));
  const configPath = join(root, 'config.json');
  try {
    await writeFile(
      configPath,
      JSON.stringify({
        model: 'anthropic/claude-sonnet-5-5',
        pluginsConfig: { [ID]: { apiKey: '${keychain:SECRET}', mode: 'ask', enabled: false, root: '/old' } },
      }),
    );
    const saved = await savePluginSettings(configPath, CATALOG, ID, {
      mode: 'allow',
      limit: 42,
      enabled: true,
      root: '',
      args: ['-y', 'server'],
    });
    assert.deepEqual(saved, { mode: 'allow', limit: 42, enabled: true, args: ['-y', 'server'] });

    const raw = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
    assert.equal(raw['model'], 'anthropic/claude-sonnet-5-5');
    const plugin = (raw['pluginsConfig'] as Record<string, Record<string, unknown>>)[ID];
    assert.equal(plugin?.['apiKey'], '${keychain:SECRET}');
    assert.equal(plugin?.['mode'], 'allow');
    assert.equal(plugin?.['limit'], 42);
    assert.equal(plugin?.['enabled'], true);
    assert.deepEqual(plugin?.['args'], ['-y', 'server']);
    assert.ok(!('root' in (plugin ?? {})));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('保存拒绝目录外的插件、未知字段与非法类型', async () => {
  const root = await mkdtemp(join(tmpdir(), 'once-plugin-reject-'));
  const configPath = join(root, 'config.json');
  try {
    await assert.rejects(
      () => savePluginSettings(configPath, CATALOG, '@once/plugin-unknown', { mode: 'ask' }),
      /插件目录中没有/,
    );
    await assert.rejects(
      () => savePluginSettings(configPath, CATALOG, ID, { apiKey: 'x' }),
      /没有配置项/,
    );
    await assert.rejects(
      () => savePluginSettings(configPath, CATALOG, ID, { mode: 'nope' }),
      /只能是/,
    );
    await assert.rejects(
      () => savePluginSettings(configPath, CATALOG, ID, { limit: '42' }),
      /必须是数字/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
