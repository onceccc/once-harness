/** 插件作者的测试工具：内存 harness + 可选 Provider / 工具 / 钩子。 */

import {
  createHarness,
  silentLogger,
  type ApprovalHandler,
  type Harness,
  type HarnessEvent,
  type HookHandler,
  type HookName,
  type Limits,
  type Plugin,
  type Provider,
  type ProviderEvent,
  type SessionHandle,
  type Tool,
  type TurnResult,
} from '@once/kernel';

export interface TestKernelOptions {
  provider?: Provider;
  tools?: readonly Tool[];
  hooks?: { [K in HookName]?: HookHandler<K> };
  limits?: Partial<Limits>;
  approve?: ApprovalHandler;
  cwd?: string;
  model?: string;
  now?: () => number;
}

export interface TestKernel {
  harness: Harness;
  events: HarnessEvent[];
  run(input: string): Promise<TurnResult>;
  session(): SessionHandle | undefined;
  loadPlugin(plugin: Plugin, config?: Record<string, unknown>): Promise<void>;
}

const TEST_OWNER = '@once/test-kernel';

export function createTestKernel(options: TestKernelOptions = {}): TestKernel {
  const events: HarnessEvent[] = [];
  let ids = 0;
  let time = 1_700_000_000_000;
  const harness = createHarness({
    harnessVersion: 'test',
    newId: (prefix) => `${prefix}-${++ids}`,
    now: options.now ?? (() => ++time),
    ...(options.limits ? { limits: options.limits } : {}),
    approve: options.approve ?? (async () => ({ allowed: true, scope: 'once' as const })),
    logger: silentLogger,
  });
  harness.subscribe((event) => events.push(event));

  const provider = options.provider ?? createEchoProvider();
  const model = options.model ?? `${provider.id}/${provider.listModels()[0]?.id ?? 'model'}`;
  const cwd = options.cwd ?? '/work';

  const context = harness.createPluginContext({
    id: TEST_OWNER,
    dataDir: '/tmp/once-test-kernel',
    config: {},
    logger: silentLogger,
  });
  context.registerProvider(provider);
  for (const tool of options.tools ?? []) context.registerTool(tool);
  for (const [name, handler] of Object.entries(options.hooks ?? {})) {
    if (!handler) continue;
    context.on(name as HookName, handler as unknown as HookHandler<HookName>);
  }
  harness.commitPlugin(TEST_OWNER);

  let current: SessionHandle | undefined;
  const getSession = async (): Promise<SessionHandle> => {
    current ??= await harness.createSession({ cwd, model });
    return current;
  };

  return {
    harness,
    events,
    async run(input) {
      return (await getSession()).run(input);
    },
    session: () => current,
    async loadPlugin(plugin, config = {}) {
      const ctx = harness.createPluginContext({
        id: plugin.id,
        dataDir: `/tmp/once-test-kernel/${plugin.id}`,
        config,
        logger: silentLogger,
      });
      await plugin.setup(ctx);
      harness.commitPlugin(plugin.id);
    },
  };
}

export function createEchoProvider(): Provider {
  return {
    id: 'test',
    listModels: () => [
      { id: 'model', contextWindow: 128_000, maxOutputTokens: 4096, supportsTools: true },
    ],
    async *stream(request): AsyncIterable<ProviderEvent> {
      const lastUser = [...request.messages].reverse().find((message) => message.role === 'user');
      const text = lastUser?.blocks
        .filter((block) => block.type === 'text')
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('') ?? '';
      yield { type: 'text', index: 0, delta: `echo:${text}` };
      yield { type: 'finish', reason: 'stop' };
    },
  };
}
