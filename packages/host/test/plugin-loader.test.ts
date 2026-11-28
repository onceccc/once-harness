import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadPluginModule,
  PluginLoadError,
  PluginSkippedError,
} from '@once/host';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

test('从本地目录加载带 manifest 的插件，并按 harness.main 导入', async () => {
  await withPlugin(
    {
      manifest: {
        apiVersion: 1,
        main: './entry.js',
        platforms: ['darwin', 'win32'],
        requires: { harness: '>=0.0.0 <1.0.0' },
      },
      mainFile: 'entry.js',
      source: `export default { id: 'fixture-good', setup() {} };`,
    },
    async (dir) => {
      const loaded = await loadPluginModule(dir, {
        cwd: repoRoot,
        harnessVersion: '0.0.0',
        platform: 'darwin',
      });
      assert.equal(loaded.plugin.id, 'fixture-good');
      assert.equal(loaded.manifest.apiVersion, 1);
    },
  );
});

test('裸包说明符可以加载仓库内插件（store-jsonl）', async () => {
  const loaded = await loadPluginModule('@once/plugin-store-jsonl', {
    cwd: repoRoot,
    harnessVersion: '0.0.0',
    platform: 'darwin',
  });
  assert.equal(loaded.plugin.id, '@once/plugin-store-jsonl');
  assert.equal(loaded.manifest.apiVersion, 1);
});

test('apiVersion / requires / 平台 / 清单错误分别报告', async () => {
  await withPlugin(
    {
      manifest: { apiVersion: 99, main: './index.js' },
      source: `export default { id: 'x', setup() {} };`,
    },
    async (dir) => {
      await assert.rejects(
        loadPluginModule(dir, { cwd: repoRoot, harnessVersion: '0.0.0', platform: 'darwin' }),
        PluginLoadError,
      );
    },
  );

  await withPlugin(
    {
      manifest: { apiVersion: 1, main: './index.js', requires: { harness: '>=99.0.0' } },
      source: `export default { id: 'x', setup() {} };`,
    },
    async (dir) => {
      await assert.rejects(
        loadPluginModule(dir, { cwd: repoRoot, harnessVersion: '0.0.0', platform: 'darwin' }),
        /要求 harness/,
      );
    },
  );

  await withPlugin(
    {
      manifest: { apiVersion: 1, main: './index.js', platforms: ['linux'] },
      source: `export default { id: 'x', setup() {} };`,
    },
    async (dir) => {
      await assert.rejects(
        loadPluginModule(dir, { cwd: repoRoot, harnessVersion: '0.0.0', platform: 'darwin' }),
        PluginSkippedError,
      );
    },
  );

  await withPlugin(
    { source: `export default { id: 'x', setup() {} };` },
    async (dir) => {
      await assert.rejects(
        loadPluginModule(dir, { cwd: repoRoot, harnessVersion: '0.0.0', platform: 'darwin' }),
        /缺少 package.json 的 harness 清单/,
      );
    },
  );

  await withPlugin(
    {
      manifest: { apiVersion: 1, main: './missing.js' },
      source: `export default { id: 'x', setup() {} };`,
    },
    async (dir) => {
      await assert.rejects(
        loadPluginModule(dir, { cwd: repoRoot, harnessVersion: '0.0.0', platform: 'darwin' }),
        /加载插件模块失败/,
      );
    },
  );

  await withPlugin(
    {
      manifest: { apiVersion: 1, main: './index.js' },
      source: `export const notDefault = 1;`,
    },
    async (dir) => {
      await assert.rejects(
        loadPluginModule(dir, { cwd: repoRoot, harnessVersion: '0.0.0', platform: 'darwin' }),
        /默认导出/,
      );
    },
  );
});

test('插件目录缺少 package.json 时给出明确错误', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'once-plugin-empty-'));
  try {
    await assert.rejects(
      loadPluginModule(dir, { cwd: repoRoot, harnessVersion: '0.0.0', platform: 'darwin' }),
      /缺少 package.json/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

interface PluginFixture {
  manifest?: Record<string, unknown>;
  mainFile?: string;
  source?: string;
}

async function withPlugin(
  fixture: PluginFixture,
  run: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'once-plugin-'));
  try {
    await mkdir(dir, { recursive: true });
    const pkg: Record<string, unknown> = {
      name: `fixture-${Date.now()}`,
      version: '0.0.0',
      type: 'module',
      main: './index.js',
    };
    if (fixture.manifest) pkg['harness'] = fixture.manifest;
    await writeFile(join(dir, 'package.json'), JSON.stringify(pkg));
    await writeFile(join(dir, fixture.mainFile ?? 'index.js'), fixture.source ?? '');
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
