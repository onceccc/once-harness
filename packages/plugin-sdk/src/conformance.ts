/** 插件一致性测试：清单、setup/卸载、冲突、钩子取消、dispose 幂等与卸载后不再被调用。 */

import {
  API_VERSION,
  HarnessError,
  RegistryConflictError,
  createHarness,
  silentLogger,
  type Harness,
  type HookName,
  type Plugin,
  type PluginContext,
  type PluginManifest,
  type SessionView,
  type Tool,
  type ToolSpec,
} from '@once/kernel';

export interface ConformanceOptions {
  manifest?: PluginManifest;
  config?: Record<string, unknown>;
  setupTimeoutMs?: number;
  /** 仅当 manifest.platforms 存在时用于校验。 */
  platform?: string;
}

export interface ConformanceCaseResult {
  name: string;
  passed: boolean;
  error?: string;
}

export interface ConformanceReport {
  pluginId: string;
  passed: boolean;
  cases: ConformanceCaseResult[];
}

const PROBE_ID = '@once/conformance-probe';

export async function runPluginConformanceTests(
  plugin: Plugin,
  options: ConformanceOptions = {},
): Promise<ConformanceReport> {
  const pluginId = typeof plugin?.id === 'string' ? plugin.id : '<unnamed>';
  const cases: ConformanceCaseResult[] = [];
  const runCase = async (name: string, run: () => Promise<void> | void): Promise<boolean> => {
    try {
      await run();
      cases.push({ name, passed: true });
      return true;
    } catch (err) {
      cases.push({ name, passed: false, error: errorMessage(err) });
      return false;
    }
  };
  const report = (): ConformanceReport => ({
    pluginId,
    passed: cases.every((item) => item.passed),
    cases,
  });

  const shaped = await runCase('plugin-shape', () => {
    if (!pluginId || pluginId === '<unnamed>') throw new Error('插件缺少 id');
    if (typeof plugin.setup !== 'function') throw new Error('插件缺少 setup');
  });
  if (!shaped || !plugin.id) return report();

  await runCase('manifest', () => checkManifest(options));

  const harness = createHarness({
    harnessVersion: 'conformance',
    newId: (prefix) => `${prefix}-${caseId()}`,
    logger: silentLogger,
  });
  let context: PluginContext | undefined;
  const setupOk = await runCase('setup', async () => {
    context = harness.createPluginContext({
      id: plugin.id,
      dataDir: `/tmp/once-conformance/${plugin.id}`,
      config: options.config ?? {},
      logger: silentLogger,
    });
    await withTimeout(
      Promise.resolve(plugin.setup(context)),
      options.setupTimeoutMs ?? 5_000,
      `插件 ${plugin.id} setup`,
    );
    harness.commitPlugin(plugin.id);
  });
  if (!setupOk || !context) {
    await harness.revokePlugin(plugin.id).catch(() => undefined);
    return report();
  }

  await runCase('hook-cancellation', async () => {
    const probe = harness.createPluginContext({
      id: PROBE_ID,
      dataDir: '/tmp/once-conformance/probe',
      logger: silentLogger,
    });
    let called = 0;
    const off = probe.on('turn.start', () => {
      called++;
    });
    off();
    harness.commitPlugin(PROBE_ID);
    await harness.hooks.run(
      'turn.start',
      { session: sampleSession(), turnId: 'turn-1', input: { text: 'probe' } },
      { sessionId: 'conformance', log: silentLogger },
    );
    await harness.revokePlugin(PROBE_ID);
    if (called !== 0) throw new Error('钩子取消函数没有生效');
  });

  await runCase('dispose-idempotent', async () => {
    if (!plugin.dispose) return;
    await plugin.dispose();
    await plugin.dispose();
  });

  const before = harness.registry.snapshot();

  await runCase('unload', async () => {
    await harness.revokePlugin(plugin.id);
    expectHarnessError(() => context?.registerTool(sampleTool('late_tool')), 'plugin_unloaded');
    expectHarnessError(() => context?.emit('plugin:late', {}), 'plugin_unloaded');
  });

  await runCase('post-unload-no-calls', () => {
    for (const tool of before.tools) {
      if (harness.registry.resolveTool(tool.name)) {
        throw new Error(`卸载后仍能解析工具: ${tool.name}`);
      }
    }
    const snapshot = harness.registry.snapshot();
    if (snapshot.tools.length > 0 || snapshot.providers.length > 0 || snapshot.commands.length > 0) {
      throw new Error('卸载后注册表仍有残留贡献');
    }
  });

  await runCase('registration-conflict', async () => {
    const first = before.tools[0];
    if (!first) return;
    const other = createHarness({
      harnessVersion: 'conformance',
      newId: (prefix) => `${prefix}-${caseId()}`,
      logger: silentLogger,
    });
    try {
      const a = other.createPluginContext({
        id: 'conformance-a',
        dataDir: '/tmp/once-conformance/a',
        logger: silentLogger,
      });
      a.registerTool(toolFromSpec(first));
      other.commitPlugin('conformance-a');

      const b = other.createPluginContext({
        id: 'conformance-b',
        dataDir: '/tmp/once-conformance/b',
        logger: silentLogger,
      });
      b.registerTool(toolFromSpec(first));
      try {
        other.commitPlugin('conformance-b');
        throw new Error('冲突注册没有失败');
      } catch (err) {
        if (!(err instanceof RegistryConflictError)) throw err;
      }
      if (!other.registry.resolveTool(first.name)) throw new Error('冲突导致先注册工具丢失');
    } finally {
      await other.revokePlugin('conformance-b');
      await other.revokePlugin('conformance-a');
    }
  });

  return report();
}

function checkManifest(options: ConformanceOptions): void {
  const manifest = options.manifest;
  if (!manifest) return;
  if (manifest.apiVersion !== API_VERSION) {
    throw new Error(`apiVersion=${manifest.apiVersion} 与内核 ${API_VERSION} 不兼容`);
  }
  if (typeof manifest.main !== 'string' || manifest.main.length === 0) {
    throw new Error('harness.main 必须是非空字符串');
  }
  if (manifest.platforms && options.platform && !manifest.platforms.includes(options.platform)) {
    throw new Error(`插件不支持平台 ${options.platform}`);
  }
}

function expectHarnessError(run: () => unknown, code: HarnessError['code']): void {
  try {
    run();
  } catch (err) {
    if (err instanceof HarnessError && err.code === code) return;
    throw err;
  }
  throw new Error(`期望 HarnessError(${code})，但没有抛错`);
}

function sampleSession(): SessionView {
  return {
    id: 'conformance',
    cwd: '/work',
    model: 'test/model',
    messages: [],
    status: 'idle',
  };
}

function sampleTool(name: string): Tool {
  return {
    name,
    description: 'conformance',
    inputSchema: { type: 'object' },
    annotations: { readOnly: true },
    async execute() {
      return { content: 'ok' };
    },
  };
}

function toolFromSpec(spec: ToolSpec): Tool {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
    ...(spec.annotations ? { annotations: spec.annotations } : {}),
    async execute() {
      return { content: 'ok' };
    },
  };
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  if (ms <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

let counter = 0;
function caseId(): string {
  return String(++counter);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
