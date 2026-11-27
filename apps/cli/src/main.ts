import { createInterface, type Interface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { resolve } from 'node:path';

import {
  ContextManager,
  ExtractiveSummarizer,
  Session,
  runTurn,
  type ApprovalRequest,
  type Approver,
  type EventSink,
  type HarnessEvent,
  type Provider,
} from '@once-harness/core';
import { detectShell } from '@once-harness/platform';
import { AnthropicProvider } from '@once-harness/provider-anthropic';
import { MockProvider, type MockAction } from '@once-harness/provider-mock';
import { OpenAiProvider } from '@once-harness/provider-openai';
import {
  DefaultPolicy,
  DefaultToolExecutor,
  JsonlStore,
  McpClient,
  ToolRegistry,
  createMcpTools,
} from '@once-harness/runtime';
import { builtinTools } from '@once-harness/tools-builtin';
import { createDemoWorkspace } from './demo';
import { renderEvent } from './renderer';

const SYSTEM_PROMPT = [
  '你是 once-harness 的编码助手，在一个本地工作目录中完成用户任务。',
  '',
  '工作原则：',
  '1. 需要了解文件内容时先读取，不要凭猜测修改。',
  '2. 修改代码时优先使用精确替换，确保 old_string 在文件中唯一。',
  '3. 修改后运行验证命令，并依据输出决定是否继续修正。',
  '4. 不要执行破坏性命令；确有必要时先说明原因。',
  '5. 任务完成后停止调用工具，直接向用户汇报结果。',
].join('\n');

type ProviderKind = 'mock' | 'openai' | 'anthropic';

interface CliOptions {
  provider: ProviderKind;
  model: string | null;
  resume: string | null;
  yes: boolean;
  task: string | null;
  cwd: string | null;
  dataDir: string;
  /** MCP 服务启动命令，例如 "npx -y @modelcontextprotocol/server-filesystem /tmp"。 */
  mcp: string | null;
}

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    provider: 'mock',
    model: null,
    resume: null,
    yes: false,
    task: null,
    cwd: null,
    dataDir: '.once-harness',
    mcp: null,
  };

  const readValue = (arg: string, index: number): string | null => {
    const inline = arg.indexOf('=');
    if (inline !== -1) return arg.slice(inline + 1);
    return argv[index + 1] ?? null;
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;

    if (arg === '--yes' || arg === '-y') {
      options.yes = true;
    } else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg.startsWith('--provider')) {
      const value = readValue(arg, index);
      if (arg.indexOf('=') === -1) index += 1;
      if (value === 'mock' || value === 'openai' || value === 'anthropic') {
        options.provider = value;
      } else {
        throw new Error(`未知 provider：${value ?? '(空)'}，可选 mock / openai / anthropic`);
      }
    } else if (arg.startsWith('--model')) {
      options.model = readValue(arg, index);
      if (arg.indexOf('=') === -1) index += 1;
    } else if (arg.startsWith('--resume')) {
      options.resume = readValue(arg, index);
      if (arg.indexOf('=') === -1) index += 1;
    } else if (arg.startsWith('--task')) {
      options.task = readValue(arg, index);
      if (arg.indexOf('=') === -1) index += 1;
    } else if (arg.startsWith('--cwd')) {
      options.cwd = readValue(arg, index);
      if (arg.indexOf('=') === -1) index += 1;
    } else if (arg.startsWith('--data-dir')) {
      options.dataDir = readValue(arg, index) ?? options.dataDir;
      if (arg.indexOf('=') === -1) index += 1;
    } else if (arg.startsWith('--mcp')) {
      options.mcp = readValue(arg, index);
      if (arg.indexOf('=') === -1) index += 1;
    }
  }

  return options;
}

/** 控制台审批。--yes 用于演示与 CI，真实使用时必须人工确认。 */
class InteractiveApprover implements Approver {
  private readlineInterface: Interface | null = null;

  constructor(private readonly autoApprove: boolean) {}

  private get readline(): Interface {
    this.readlineInterface ??= createInterface({ input: stdin, output: stdout });
    return this.readlineInterface;
  }

  async request(request: ApprovalRequest): Promise<boolean> {
    if (this.autoApprove) {
      console.log(`[approve] 自动允许 ${request.toolName}：${request.summary}`);
      return true;
    }
    const answer = await this.readline.question(
      `[approve] 需要确认 [${request.risk}] ${request.summary}，是否允许？(y/N) `,
    );
    return /^y(es)?$/i.test(answer.trim());
  }

  close(): void {
    this.readlineInterface?.close();
    this.readlineInterface = null;
  }
}

interface ProviderBundle {
  provider: Provider;
  model: string;
}

function createProvider(options: CliOptions, mockSteps: MockAction[][]): ProviderBundle {
  if (options.provider === 'openai') {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error('使用 openai provider 需要设置环境变量 OPENAI_API_KEY');
    }
    return {
      provider: new OpenAiProvider({
        apiKey,
        ...(process.env.OPENAI_BASE_URL ? { baseUrl: process.env.OPENAI_BASE_URL } : {}),
      }),
      model: options.model ?? 'gpt-4o-mini',
    };
  }

  if (options.provider === 'anthropic') {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error('使用 anthropic provider 需要设置环境变量 ANTHROPIC_API_KEY');
    }
    return {
      provider: new AnthropicProvider({
        apiKey,
        ...(process.env.ANTHROPIC_BASE_URL ? { baseUrl: process.env.ANTHROPIC_BASE_URL } : {}),
      }),
      model: options.model ?? 'claude-sonnet-4-5',
    };
  }

  return {
    provider: new MockProvider({ steps: mockSteps, chunkDelayMs: 8 }),
    model: options.model ?? 'mock-1',
  };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  const store = new JsonlStore({ rootDir: resolve(options.dataDir) });

  // ---- 工作目录与任务 ----
  let cwd: string;
  let demoDir: string | null = null;
  let demoSteps: MockAction[][] = [];

  const wantsDemo = options.provider === 'mock' && options.cwd === null && options.resume === null;

  if (wantsDemo) {
    const workspace = await createDemoWorkspace();
    cwd = workspace.dir;
    demoDir = workspace.dir;
    demoSteps = workspace.steps;
  } else {
    cwd = resolve(options.cwd ?? process.cwd());
  }

  const task =
    options.task ?? (wantsDemo ? '把 greet.ts 的问候语改为 Hello，并运行检查脚本验证' : null);

  if (options.resume === null && task === null) {
    throw new Error('非演示模式必须通过 --task 指定任务');
  }

  // ---- 会话：新建或从检查点恢复 ----
  let session: Session;
  if (options.resume !== null) {
    const snapshot = await store.loadCheckpoint('main', options.resume);
    if (!snapshot) {
      throw new Error(`找不到会话检查点：${options.resume}（目录 ${store.sessionDir('main', options.resume)}）`);
    }
    session = Session.restore(snapshot);
  } else {
    session = new Session({ limits: { maxSteps: 16 } });
  }

  // ---- 组件装配 ----
  const bundle = createProvider(options, demoSteps);

  const shell = detectShell();
  const registry = new ToolRegistry();
  registry.registerAll(builtinTools);

  // 外部工具通过 MCP 接入，与内置工具注册进同一个 registry，执行路径完全一致。
  let mcpClient: McpClient | null = null;
  if (options.mcp) {
    const [command, ...args] = options.mcp.trim().split(/\s+/);
    if (!command) throw new Error('--mcp 需要提供启动命令');
    mcpClient = await McpClient.connect(command, args);
    const specs = await mcpClient.listTools();
    registry.registerAll(createMcpTools(mcpClient, specs));
    console.log(`MCP: ${command} 提供 ${specs.length} 个工具`);
  }

  const approver = new InteractiveApprover(options.yes);
  const executor = new DefaultToolExecutor({
    registry,
    approver,
    policy: new DefaultPolicy({ autoAllowSafe: true }),
  });

  const context = new ContextManager({
    model: bundle.model,
    system: SYSTEM_PROMPT,
    tools: registry.specs(),
    maxOutputTokens: 4096,
    // 超预算时压缩历史而不是直接丢弃，避免长会话丢失早期约束。
    summarizer: new ExtractiveSummarizer(),
  });

  let persistChain: Promise<void> = Promise.resolve();
  const emit: EventSink = (event: HarnessEvent) => {
    renderEvent(event);
    // 事件串行落盘：并发 appendFile 可能交错写坏 JSONL 行。
    persistChain = persistChain
      .then(() => store.appendEvent(session.agentId, session.id, event))
      .catch((error: unknown) => {
        console.error('[store] 事件写入失败：', error);
      });
  };

  console.log(`工作目录: ${cwd}`);
  console.log(`Provider: ${bundle.provider.id}（模型 ${bundle.model}）`);
  console.log(`Shell: ${shell.kind} (${shell.executable})`);
  console.log(`工具: ${registry.specs().map((spec) => spec.name).join(', ')}`);
  console.log(`会话: ${session.id}${options.resume ? '（已从检查点恢复）' : ''}`);
  if (task) console.log(`任务: ${task}`);

  try {
    // 恢复模式下若未给新任务，则只汇报状态而不发起新一轮。
    if (task === null) {
      console.log(`\n已恢复会话，共 ${session.messages.length} 条消息。使用 --task 继续对话。`);
      return;
    }

    const outcome = await runTurn(session, task, {
      provider: bundle.provider,
      context,
      executor,
      emit,
      cwd,
      shell,
      onCheckpoint: (current) => store.saveCheckpoint(current),
    });

    await persistChain;

    console.log(`\n会话 ${session.id} 完成：stop=${outcome.stopReason}，步数=${outcome.steps}`);
    console.log(`事件日志: ${store.sessionDir(session.agentId, session.id)}`);
    if (demoDir) console.log(`演示目录: ${demoDir}`);
  } finally {
    approver.close();
    mcpClient?.close();
  }
}

function printHelp(): void {
  console.log(
    [
      'once-harness CLI',
      '',
      '用法:',
      '  npm run cli -- [选项]',
      '',
      '选项:',
      '  --provider <名称>  mock | openai | anthropic，默认 mock',
      '  --model <名称>     模型名；缺省 mock-1 / gpt-4o-mini / claude-sonnet-4-5',
      '  --task <文本>      任务描述；非演示模式必填',
      '  --cwd <目录>       工作目录；mock 模式不指定则创建临时演示工作区',
      '  --resume <会话ID>  从检查点恢复会话',
      '  --yes, -y          自动批准所有工具调用（演示与 CI 用）',
      '  --data-dir <目录>  事件与检查点目录，默认 ./.once-harness',
      '  --mcp <命令>       启动 MCP 服务并注册其工具，例如 "node mcp-server.mjs"',
      '  --help, -h         显示帮助',
      '',
      '环境变量:',
      '  OPENAI_API_KEY / OPENAI_BASE_URL',
      '  ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL',
    ].join('\n'),
  );
}

main().catch((error: unknown) => {
  console.error('运行失败：', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
