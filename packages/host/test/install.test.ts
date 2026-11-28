import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger } from '@once/kernel';
import {
  createHost,
  HostError,
  InstallError,
  PluginInstaller,
  type NpmRunner,
} from '@once/host';
import { testTool, toolsPlugin } from '../../kernel/test/helpers.ts';

test('安装 npm 插件、启用、插件列表标记与删除', async () => {
  await withRoot(async (root) => {
    const calls: string[][] = [];
    const host = await createHost({
      config: { model: 'scripted/model', cwd: '/work', dataDir: root },
      configFiles: false,
      plugins: [toolsPlugin('builtin', [testTool({ name: 'builtin_tool' })])],
      npmRunner: fakeNpm(calls),
      logger: silentLogger,
    });
    try {
      const installed = await host.installPlugin('fixture-plugin@1.0.0');
      assert.equal(installed.id, 'fixture-plugin');
      assert.equal(installed.version, '1.0.0');
      assert.equal(installed.state.state, 'active');
      assert.equal(host.harness.registry.resolveTool('fixture_tool')?.name, 'fixture_tool');
      assert.equal(host.isBuiltinPlugin('fixture-plugin'), false);
      assert.equal(host.isBuiltinPlugin('builtin'), true);
      assert.equal(
        host.pluginStates().find((state) => state.id === 'fixture-plugin')?.state,
        'active',
      );
      assert.equal(existsSync(join(root, 'plugins', 'package-lock.json')), true);

      assert.deepEqual(calls[0], [
        'install',
        'fixture-plugin@1.0.0',
        '--save-exact',
        '--no-audit',
        '--no-fund',
      ]);

      await host.removePlugin('fixture-plugin');
      assert.equal(host.harness.registry.resolveTool('fixture_tool'), undefined);
      assert.equal(host.pluginStates().some((state) => state.id === 'fixture-plugin'), false);
      assert.deepEqual(calls.at(-1)?.[0], 'uninstall');
    } finally {
      await host.close();
    }
  });
});

test('内置插件不可删除，非法说明符不调用 npm', async () => {
  await withRoot(async (root) => {
    const calls: string[][] = [];
    const host = await createHost({
      config: { model: 'scripted/model', cwd: '/work', dataDir: root },
      configFiles: false,
      plugins: [toolsPlugin('builtin', [testTool({ name: 'builtin_tool' })])],
      npmRunner: fakeNpm(calls),
      logger: silentLogger,
    });
    try {
      await assert.rejects(
        host.removePlugin('builtin'),
        (err: unknown) => err instanceof HostError && err.code === 'plugin_builtin',
      );
      await assert.rejects(
        host.installPlugin('../evil'),
        (err: unknown) => err instanceof InstallError,
      );
      assert.deepEqual(calls, []);
    } finally {
      await host.close();
    }
  });
});

function fakeNpm(calls: string[][]): NpmRunner {
  return async (args, cwd) => {
    calls.push([...args]);
    const verb = args[0];
    const spec = args[1];
    if (!verb || !spec) return;
    if (verb === 'install') {
      const name = PluginInstaller.parsePackageName(spec);
      const dir = join(cwd, 'node_modules', name);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name,
          version: '1.0.0',
          type: 'module',
          main: './index.js',
          harness: { apiVersion: 1, main: './index.js' },
        }),
      );
      await writeFile(
        join(dir, 'index.js'),
        `export default {
  id: 'fixture-plugin',
  setup(ctx) {
    ctx.registerTool({
      name: 'fixture_tool',
      description: 'fixture',
      inputSchema: { type: 'object' },
      annotations: { readOnly: true },
      async execute() { return { content: 'ok' }; },
    });
  },
};
`,
      );
      await writeFile(join(cwd, 'package-lock.json'), '{}\n');
    }
    if (verb === 'uninstall') {
      await rm(join(cwd, 'node_modules', spec), { recursive: true, force: true });
    }
  };
}

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'once-install-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
