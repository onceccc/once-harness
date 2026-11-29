import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureProvider, parseProviderSetupInput } from '@once/desktop';
import { loadHostConfig } from '@once/host';

test('引导把 Key 写入钥匙串，配置只保存占位符与模型', async () => {
  const root = await mkdtemp(join(tmpdir(), 'once-provider-setup-'));
  const configPath = join(root, '.once', 'config.json');
  const calls: Array<[string, string]> = [];
  try {
    const result = await configureProvider(
      { provider: 'anthropic', apiKey: 'sk-ant-secret' },
      {
        configPath,
        keychain: async (name, value) => {
          calls.push([name, value]);
        },
      },
    );
    assert.deepEqual(calls, [['ANTHROPIC_API_KEY', 'sk-ant-secret']]);
    assert.equal(result.model, 'anthropic/claude-sonnet-5-5');
    const raw = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
    assert.equal(raw['model'], 'anthropic/claude-sonnet-5-5');
    const pluginsConfig = raw['pluginsConfig'] as Record<string, Record<string, unknown>>;
    assert.equal(
      pluginsConfig['@once/plugin-provider-anthropic']?.['apiKey'],
      '${keychain:ANTHROPIC_API_KEY}',
    );
    assert.ok(!JSON.stringify(raw).includes('sk-ant-secret'));

    // 写入的配置能被宿主按钥匙串插值读回。
    const loaded = await loadHostConfig({
      homeDir: root,
      cwd: root,
      files: { user: configPath },
      keychain: {
        get: async (name) => (name === 'ANTHROPIC_API_KEY' ? 'sk-resolved' : undefined),
      },
    });
    assert.equal(loaded.config.model, 'anthropic/claude-sonnet-5-5');
    assert.equal(
      loaded.config.pluginsConfig['@once/plugin-provider-anthropic']?.['apiKey'],
      'sk-resolved',
    );

    if (process.platform !== 'win32') {
      const mode = (await stat(configPath)).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('兼容网关写入 baseUrl 与自定义模型，并删除旧字段', async () => {
  const root = await mkdtemp(join(tmpdir(), 'once-provider-custom-'));
  const configPath = join(root, '.once', 'config.json');
  try {
    await mkdir(join(root, '.once'), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        model: 'mock/scripted',
        cwd: '/work',
        pluginsConfig: {
          '@once/plugin-provider-openai': { apiKey: 'old', baseUrl: 'https://old.test' },
          other: { keep: true },
        },
      }),
    );
    await configureProvider(
      {
        provider: 'custom',
        apiKey: 'sk-deep-secret',
        baseUrl: 'https://api.deepseek.com/',
        model: 'deepseek-chat',
      },
      { configPath, keychain: async () => undefined },
    );
    const raw = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
    assert.equal(raw['model'], 'openai/deepseek-chat');
    assert.equal(raw['cwd'], '/work');
    const pluginsConfig = raw['pluginsConfig'] as Record<string, Record<string, unknown>>;
    const openai = pluginsConfig['@once/plugin-provider-openai'];
    assert.equal(openai?.['apiKey'], '${keychain:OPENAI_API_KEY}');
    assert.equal(openai?.['baseUrl'], 'https://api.deepseek.com');
    const models = openai?.['models'] as Array<Record<string, unknown>>;
    assert.deepEqual(models.map((model) => model['id']), ['deepseek-chat']);
    assert.deepEqual(pluginsConfig['other'], { keep: true });
    assert.ok(!JSON.stringify(raw).includes('sk-deep-secret'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('切换 Provider 时模型跟随；同 Provider 保留已选模型并清理网关字段', async () => {
  const root = await mkdtemp(join(tmpdir(), 'once-provider-preserve-'));
  const configPath = join(root, '.once', 'config.json');
  try {
    await mkdir(join(root, '.once'), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        model: 'anthropic/claude-opus-5-5',
        pluginsConfig: {
          '@once/plugin-provider-openai': {
            apiKey: '${keychain:OPENAI_API_KEY}',
            baseUrl: 'https://api.deepseek.com',
            models: [{ id: 'deepseek-chat', contextWindow: 64000, supportsTools: true }],
          },
        },
      }),
    );
    await configureProvider(
      { provider: 'openai', apiKey: 'sk-new' },
      { configPath, keychain: async () => undefined },
    );
    let raw = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
    assert.equal(raw['model'], 'openai/gpt-4.1');
    let openai = (raw['pluginsConfig'] as Record<string, Record<string, unknown>>)[
      '@once/plugin-provider-openai'
    ];
    assert.equal(openai?.['baseUrl'], undefined);
    assert.equal(openai?.['models'], undefined);
    assert.equal(openai?.['apiKey'], '${keychain:OPENAI_API_KEY}');

    // 已经是 OpenAI 直连的模型时，再次保存不重置用户选择。
    await writeFile(
      configPath,
      JSON.stringify({ model: 'openai/gpt-4o', pluginsConfig: {} }),
    );
    await configureProvider(
      { provider: 'openai', apiKey: 'sk-new' },
      { configPath, keychain: async () => undefined },
    );
    raw = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
    assert.equal(raw['model'], 'openai/gpt-4o');

    // 从 DeepSeek 切到另一个兼容模型时跟随新模型。
    await writeFile(
      configPath,
      JSON.stringify({ model: 'openai/deepseek-flash', pluginsConfig: {} }),
    );
    await configureProvider(
      {
        provider: 'custom',
        apiKey: 'sk-deep',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-chat',
      },
      { configPath, keychain: async () => undefined },
    );
    raw = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
    assert.equal(raw['model'], 'openai/deepseek-chat');
    openai = (raw['pluginsConfig'] as Record<string, Record<string, unknown>>)[
      '@once/plugin-provider-openai'
    ];
    const models = openai?.['models'] as Array<Record<string, unknown>>;
    assert.deepEqual(models.map((model) => model['id']), ['deepseek-chat']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('来自渲染层的配置参数被严格校验', () => {
  assert.throws(() => parseProviderSetupInput(null), /对象/);
  assert.throws(() => parseProviderSetupInput({ provider: 'other', apiKey: 'k' }), /Provider/);
  assert.throws(() => parseProviderSetupInput({ provider: 'anthropic', apiKey: ' ' }), /长度/);
  assert.throws(
    () => parseProviderSetupInput({ provider: 'anthropic', apiKey: 'bad\nkey' }),
    /ASCII/,
  );
  assert.throws(
    () => parseProviderSetupInput({ provider: 'custom', apiKey: 'k', model: 'm' }),
    /Base URL/,
  );
  assert.throws(
    () =>
      parseProviderSetupInput({
        provider: 'custom',
        apiKey: 'k',
        baseUrl: 'ftp://example.test',
        model: 'm',
      }),
    /http/,
  );
  assert.throws(
    () =>
      parseProviderSetupInput({
        provider: 'custom',
        apiKey: 'k',
        baseUrl: 'https://example.test',
        model: '',
      }),
    /模型名称/,
  );
  assert.throws(
    () =>
      parseProviderSetupInput({
        provider: 'custom',
        apiKey: 'k',
        baseUrl: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-chat',
      }),
    /Anthropic 兼容端点/,
  );
  const parsed = parseProviderSetupInput({
    provider: 'custom',
    apiKey: '  sk-key  ',
    baseUrl: 'https://example.test/',
    model: ' local-model ',
  });
  assert.deepEqual(parsed, {
    provider: 'custom',
    apiKey: 'sk-key',
    baseUrl: 'https://example.test',
    model: 'local-model',
  });
});
