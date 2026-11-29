import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ConfigError, loadHostConfig } from '@once/host';

test('用户 < 项目 < CLI 优先级；项目只能收紧插件集并忽略 pluginsConfig', async () => {
  await withTemp(async (root) => {
    const user = join(root, 'user.json');
    const project = join(root, 'project.json');
    await writeConfig(user, {
      model: 'user/model',
      plugins: ['a', 'b'],
      store: 'b',
      limits: { maxSteps: 10, toolTimeoutMs: 500 },
      pluginsConfig: { a: { x: 1, shared: 'user' } },
    });
    await writeConfig(project, {
      model: 'project/model',
      plugins: ['b'],
      limits: { maxSteps: 5 },
      pluginsConfig: { b: { z: 1 } },
      dataDir: '/evil',
      cwd: '/evil',
    });

    const loaded = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: {},
      files: { user, project },
      overrides: {
        model: 'cli/model',
        limits: { maxSteps: 3 },
        pluginsConfig: { b: { z: 2 }, c: { q: 1 } },
      },
    });

    assert.equal(loaded.config.model, 'cli/model');
    assert.deepEqual(loaded.config.plugins, ['b']);
    assert.equal(loaded.config.store, 'b');
    assert.deepEqual(loaded.config.limits, { maxSteps: 3, toolTimeoutMs: 500 });
    assert.deepEqual(loaded.config.pluginsConfig, {
      a: { x: 1, shared: 'user' },
      b: { z: 2 },
      c: { q: 1 },
    });
    assert.equal(loaded.config.dataDir, join(root, '.once'));
    assert.equal(loaded.sources.user, user);
    assert.equal(loaded.sources.project, project);
    assert.ok(loaded.warnings.some((item) => item.includes('pluginsConfig')));
    assert.ok(loaded.warnings.some((item) => item.includes('dataDir')));
    assert.ok(loaded.warnings.some((item) => item.includes('cwd')));
  });
});

test('项目配置不能引入新插件或本地路径', async () => {
  await withTemp(async (root) => {
    const user = join(root, 'user.json');
    const project = join(root, 'project.json');
    await writeConfig(user, { model: 'm', plugins: ['a'] });
    await writeConfig(project, { plugins: ['a', 'evil', './local', '/abs/plugin'] });

    const loaded = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: {},
      files: { user, project },
    });
    assert.deepEqual(loaded.config.plugins, ['a']);
    assert.equal(loaded.warnings.filter((item) => item.includes('忽略')).length, 3);
  });
});

test('用户级配置允许本地路径插件', async () => {
  await withTemp(async (root) => {
    const user = join(root, 'user.json');
    await writeConfig(user, { model: 'm', plugins: ['./local-plugin', '@scope/pkg'] });
    const loaded = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: {},
      files: { user, project: join(root, 'none.json') },
    });
    assert.deepEqual(loaded.config.plugins, ['./local-plugin', '@scope/pkg']);
  });
});

test('用户级 cwd 作为默认工作目录，显式覆盖优先，项目 cwd 忽略', async () => {
  await withTemp(async (root) => {
    const user = join(root, 'user.json');
    const project = join(root, 'project.json');
    const userCwd = join(root, 'user-workspace');
    await writeConfig(user, { model: 'm', cwd: userCwd });
    await writeConfig(project, { cwd: join(root, 'project-workspace') });

    const loaded = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: {},
      files: { user, project },
    });
    assert.equal(loaded.config.cwd, userCwd);
    assert.ok(loaded.warnings.some((item) => item.includes('cwd')));

    const overridden = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: {},
      files: { user, project },
      overrides: { cwd: join(root, 'cli-workspace') },
    });
    assert.equal(overridden.config.cwd, join(root, 'cli-workspace'));
  });
});

test('项目 store 只能选用已声明插件', async () => {
  await withTemp(async (root) => {
    const user = join(root, 'user.json');
    const project = join(root, 'project.json');
    await writeConfig(user, { model: 'm', plugins: ['a', 'b'], store: 'a' });
    await writeConfig(project, { store: 'b' });

    const allowed = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: {},
      files: { user, project },
    });
    assert.equal(allowed.config.store, 'b');

    await writeConfig(project, { store: 'evil' });
    const ignored = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: {},
      files: { user, project },
    });
    assert.equal(ignored.config.store, 'a');
    assert.ok(ignored.warnings.some((item) => item.includes('store')));
  });
});

test('${env:VAR} 插值在宿主解析，缺失时报错且不泄露其它值', async () => {
  await withTemp(async (root) => {
    const user = join(root, 'user.json');
    await writeConfig(user, {
      model: '${env:MODEL}',
      plugins: ['p'],
      pluginsConfig: { p: { token: '${env:TOKEN}' } },
    });

    const loaded = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: { MODEL: 'vendor/model', TOKEN: 'secret-value' },
      files: { user, project: join(root, 'none.json') },
    });
    assert.equal(loaded.config.model, 'vendor/model');
    assert.equal(loaded.config.pluginsConfig['p']?.['token'], 'secret-value');

    await assert.rejects(
      loadHostConfig({
        cwd: root,
        homeDir: root,
        env: { MODEL: 'vendor/model' },
        files: { user, project: join(root, 'none.json') },
      }),
      (err: unknown) =>
        err instanceof ConfigError &&
        err.message.includes('TOKEN') &&
        !err.message.includes('secret-value'),
    );
  });
});

test('${keychain:NAME} 优先读钥匙串，缺失时回退 env 并告警；重复引用只查一次', async () => {
  await withTemp(async (root) => {
    const user = join(root, 'user.json');
    await writeConfig(user, {
      model: 'm',
      plugins: ['p'],
      pluginsConfig: { p: { apiKey: '${keychain:TOKEN}', backup: '${keychain:TOKEN}' } },
    });
    let lookups = 0;
    const loaded = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: { TOKEN: 'env-value' },
      files: { user, project: join(root, 'none.json') },
      keychain: {
        get: async (name) => {
          lookups += 1;
          assert.equal(name, 'TOKEN');
          return 'keychain-value';
        },
      },
    });
    assert.equal(loaded.config.pluginsConfig['p']?.['apiKey'], 'keychain-value');
    assert.equal(loaded.config.pluginsConfig['p']?.['backup'], 'keychain-value');
    assert.equal(lookups, 1);
    assert.ok(!loaded.warnings.some((item) => item.includes('回退')));
  });

  await withTemp(async (root) => {
    const user = join(root, 'user.json');
    await writeConfig(user, {
      model: 'm',
      plugins: ['p'],
      pluginsConfig: { p: { apiKey: '${keychain:MISSING}' } },
    });
    const loaded = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: { MISSING: 'env-value' },
      files: { user, project: join(root, 'none.json') },
      keychain: { get: async () => undefined },
    });
    assert.equal(loaded.config.pluginsConfig['p']?.['apiKey'], 'env-value');
    assert.ok(loaded.warnings.some((item) => item.includes('回退到环境变量')));

    await assert.rejects(
      loadHostConfig({
        cwd: root,
        homeDir: root,
        env: {},
        files: { user, project: join(root, 'none.json') },
        keychain: { get: async () => undefined },
      }),
      (err: unknown) =>
        err instanceof ConfigError &&
        err.message.includes('MISSING') &&
        !err.message.includes('env-value'),
    );
  });

  await withTemp(async (root) => {
    const user = join(root, 'user.json');
    await writeConfig(user, {
      model: 'm',
      plugins: ['p'],
      pluginsConfig: { p: { apiKey: '${keychain:UNAVAILABLE}' } },
    });
    const loaded = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: { UNAVAILABLE: 'env-value' },
      files: { user, project: join(root, 'none.json') },
      keychain: {
        get: async () => {
          throw new Error('钥匙串锁定');
        },
      },
    });
    assert.equal(loaded.config.pluginsConfig['p']?.['apiKey'], 'env-value');
    assert.ok(loaded.warnings.some((item) => item.includes('钥匙串读取失败')));
  });
});

test('缺少 model、非法 JSON 与错误类型都被拒绝', async () => {
  await withTemp(async (root) => {
    await assert.rejects(
      loadHostConfig({ cwd: root, homeDir: root, env: {}, files: false }),
      /缺少模型/,
    );

    const badJson = join(root, 'bad.json');
    await writeFile(badJson, '{not json');
    await assert.rejects(
      loadHostConfig({
        cwd: root,
        homeDir: root,
        env: {},
        files: { user: badJson, project: join(root, 'none.json') },
      }),
      /合法 JSON/,
    );

    const badType = join(root, 'bad-type.json');
    await writeConfig(badType, { model: 'm', plugins: [1] });
    await assert.rejects(
      loadHostConfig({
        cwd: root,
        homeDir: root,
        env: {},
        files: { user: badType, project: join(root, 'none.json') },
      }),
      /plugins 必须是字符串数组/,
    );
  });
});

test('files=false 时只使用 CLI 覆盖与默认数据目录', async () => {
  await withTemp(async (root) => {
    const loaded = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: {},
      files: false,
      overrides: { model: 'cli/model', plugins: ['p'] },
    });
    assert.equal(loaded.config.model, 'cli/model');
    assert.deepEqual(loaded.config.plugins, ['p']);
    assert.equal(loaded.config.dataDir, join(root, '.once'));
    assert.deepEqual(loaded.warnings, []);
  });
});

async function writeConfig(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

async function withTemp(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'once-config-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('defaults 为最低优先级；用户 plugins 覆盖 defaults.plugins', async () => {
  await withTemp(async (root) => {
    const user = join(root, 'user.json');
    const project = join(root, 'project.json');
    await writeConfig(user, {
      model: 'user/model',
      plugins: ['u1', 'u2'],
      store: 'u1',
      limits: { maxSteps: 5 },
      pluginsConfig: { u1: { b: 2 } },
    });
    await writeConfig(project, { plugins: ['u1'], limits: { toolTimeoutMs: 100 } });

    const loaded = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: {},
      files: { user, project },
      defaults: {
        model: 'default/model',
        plugins: ['d1', 'd2'],
        store: 'd2',
        limits: { maxSteps: 9 },
        pluginsConfig: { d1: { a: 1 } },
      },
      overrides: { model: 'cli/model', dataDir: root },
    });

    assert.deepEqual(loaded.config.plugins, ['u1']);
    assert.equal(loaded.config.store, 'u1');
    assert.equal(loaded.config.model, 'cli/model');
    assert.deepEqual(loaded.config.limits, { maxSteps: 5, toolTimeoutMs: 100 });
    assert.deepEqual(loaded.config.pluginsConfig, { d1: { a: 1 }, u1: { b: 2 } });
    assert.equal(loaded.config.dataDir, root);
  });
});

test('没有用户配置时 defaults 提供发行版默认插件集', async () => {
  await withTemp(async (root) => {
    const loaded = await loadHostConfig({
      cwd: root,
      homeDir: root,
      env: {},
      files: false,
      defaults: { model: 'default/model', plugins: ['d1', 'd2'], store: 'd2' },
    });
    assert.deepEqual(loaded.config.plugins, ['d1', 'd2']);
    assert.equal(loaded.config.store, 'd2');
    assert.equal(loaded.config.model, 'default/model');
  });
});
