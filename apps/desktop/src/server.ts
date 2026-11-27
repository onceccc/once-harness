import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ContextManager,
  ExtractiveSummarizer,
  Session,
  runTurn,
  type ApprovalRequest,
  type Approver,
  type EditorContext,
  type EventSink,
  type HarnessEvent,
  type Provider,
  type ToolSpec,
} from '@once-harness/core';
import { detectShell } from '@once-harness/platform';
import { AnthropicProvider } from '@once-harness/provider-anthropic';
import { MockProvider } from '@once-harness/provider-mock';
import { OpenAiProvider } from '@once-harness/provider-openai';
import { DefaultPolicy, DefaultToolExecutor, JsonlStore, ToolRegistry } from '@once-harness/runtime';
import { builtinTools, walkFiles } from '@once-harness/tools-builtin';

const here = fileURLToPath(new URL('.', import.meta.url));

/**
 * renderer 目录解析。
 * - 开发模式（tsx 直跑）：src/ 的上一级
 * - 打包后：与 server.mjs 同级的 renderer/
 * 用「存在 index.html」作为判据，避免依赖运行环境变量。
 */
const rendererDir =
  [resolve(here, 'renderer'), resolve(here, '../renderer')].find((dir) => existsSync(join(dir, 'index.html'))) ??
  resolve(here, '../renderer');

const SYSTEM_PROMPT = [
  '你是 once-harness 的编码助手，在用户的工作目录中完成任务。',
  '',
  '工作原则：',
  '1. 需要了解文件内容时先读取，不要凭猜测修改。',
  '2. 修改代码时优先使用精确替换，确保 old_string 在文件中唯一。',
  '3. 修改后运行验证命令，依据输出决定是否继续修正。',
  '4. 不要执行破坏性命令。',
  '5. 任务完成后停止调用工具并汇报结果。',
].join('\n');

interface ServerOptions {
  cwd: string;
  port: number;
  providerKind: 'mock' | 'openai' | 'anthropic';
  model: string;
  dataDir: string;
}

function parseServerArgs(argv: readonly string[]): ServerOptions {
  const options: ServerOptions = {
    cwd: process.cwd(),
    port: 4317,
    providerKind: 'mock',
    model: 'mock-1',
    dataDir: '.once-harness',
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    const [key, inline] = arg.includes('=') ? (arg.split(/=(.*)/s) as [string, string]) : [arg, undefined];
    const value = (): string | undefined => inline ?? argv[index + 1];
    const consume = (): void => {
      if (inline === undefined) index += 1;
    };

    if (key === '--cwd') {
      options.cwd = resolve(value() ?? options.cwd);
      consume();
    } else if (key === '--port') {
      options.port = Number(value() ?? options.port);
      consume();
    } else if (key === '--provider') {
      const kind = value();
      if (kind === 'mock' || kind === 'openai' || kind === 'anthropic') options.providerKind = kind;
      consume();
    } else if (key === '--model') {
      options.model = value() ?? options.model;
      consume();
    } else if (key === '--data-dir') {
      options.dataDir = value() ?? options.dataDir;
      consume();
    }
  }

  return options;
}

/**
 * 桌面端本地服务。
 *
 * 架构取舍：故意把界面做成「本地 HTTP + SSE」而不是直接依赖 Electron IPC。
 * 原因：Electron 二进制属于原生依赖，一旦安装失败整个界面就无法验证；
 * 而 HTTP 服务可以在任何浏览器里跑通，Electron 只是再加一层 BrowserWindow 外壳。
 * 这也符合需求文档中「界面只消费事件流」的约定。
 */
async function main(): Promise<void> {
  const options = parseServerArgs(process.argv.slice(2));
  const shell = detectShell();

  const registry = new ToolRegistry();
  registry.registerAll(builtinTools);
  const toolSpecs: ToolSpec[] = registry.specs();

  const session = new Session({ limits: { maxSteps: 16 } });
  const store = new JsonlStore({ rootDir: resolve(options.dataDir) });

  const bundle = createProvider(options);

  // ---- SSE 客户端管理 ----
  const clients = new Set<ServerResponse>();

  const broadcast = (payload: unknown): void => {
    const frame = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) client.write(frame);
  };

  const emit: EventSink = (event: HarnessEvent) => {
    broadcast(event);
    void store.appendEvent(session.agentId, session.id, event).catch(() => undefined);
  };

  // ---- 审批：等待前端点击，超时自动拒绝 ----
  const pendingApprovals = new Map<string, (allowed: boolean) => void>();

  const approver: Approver = {
    request(request: ApprovalRequest): Promise<boolean> {
      return new Promise<boolean>((resolveApproval) => {
        const timer = setTimeout(() => {
          pendingApprovals.delete(request.callId);
          resolveApproval(false);
        }, 5 * 60 * 1000);

        pendingApprovals.set(request.callId, (allowed) => {
          clearTimeout(timer);
          pendingApprovals.delete(request.callId);
          resolveApproval(allowed);
        });

        broadcast({ type: 'approval.request', request });
      });
    },
  };

  const executor = new DefaultToolExecutor({
    registry,
    approver,
    policy: new DefaultPolicy({ autoAllowSafe: true }),
  });

  const context = new ContextManager({
    model: options.model,
    system: SYSTEM_PROMPT,
    tools: toolSpecs,
    maxOutputTokens: 4096,
    summarizer: new ExtractiveSummarizer(),
  });

  let running = false;
  let activeController: AbortController | null = null;

  /**
   * 界面侧上下文：当前文件、选区、Monaco 诊断。
   * 由渲染进程通过 POST /api/context 持续上报，下一轮 turn 时注入系统提示词。
   * 刻意不落盘：这是「此刻编辑器里是什么」的快照，回放时没有意义。
   */
  let editorContext: EditorContext | undefined;

  // ---- HTTP 服务 ----
  const server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${options.port}`);

    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close', () => {
        clients.delete(res);
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/state') {
      sendJson(res, 200, {
        sessionId: session.id,
        cwd: options.cwd,
        shell: { kind: shell.kind, executable: shell.executable, platform: shell.platform },
        provider: bundle.provider.id,
        model: options.model,
        tools: toolSpecs.map((spec) => ({ name: spec.name, description: spec.description })),
        messages: session.messages,
        running,
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/tree') {
      const { files } = await walkFiles({ root: options.cwd, maxFiles: 2000 });
      sendJson(res, 200, { files: files.slice(0, 500) });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/file') {
      const relative = url.searchParams.get('path') ?? '';
      const absolute = resolve(options.cwd, relative);
      if (!absolute.startsWith(options.cwd)) {
        sendJson(res, 403, { error: '路径越界' });
        return;
      }
      try {
        const content = await readFile(absolute, 'utf8');
        sendJson(res, 200, { path: relative, content: content.slice(0, 200_000) });
      } catch (error) {
        sendJson(res, 404, { error: error instanceof Error ? error.message : '读取失败' });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/context') {
      const body = await readJson(req);
      const selection =
        typeof body.selection === 'object' && body.selection !== null
          ? (body.selection as { startLine?: unknown; endLine?: unknown })
          : null;

      editorContext = {
        ...(typeof body.activeFile === 'string' && body.activeFile.length > 0
          ? { activeFile: body.activeFile }
          : {}),
        ...(Array.isArray(body.diagnostics)
          ? { diagnostics: body.diagnostics.filter((item): item is string => typeof item === 'string').slice(0, 20) }
          : {}),
        ...(selection && typeof selection.startLine === 'number' && typeof selection.endLine === 'number'
          ? { selection: { startLine: selection.startLine, endLine: selection.endLine } }
          : {}),
      };

      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/turn') {
      if (running) {
        sendJson(res, 409, { error: '上一轮仍在执行中' });
        return;
      }
      const body = await readJson(req);
      const text = typeof body.text === 'string' ? body.text : '';
      if (text.trim().length === 0) {
        sendJson(res, 400, { error: '任务不能为空' });
        return;
      }

      running = true;
      activeController = new AbortController();
      sendJson(res, 202, { accepted: true });

      void runTurn(session, text, {
        provider: bundle.provider,
        context,
        executor,
        emit,
        cwd: options.cwd,
        shell,
        signal: activeController.signal,
        ...(editorContext ? { editor: editorContext } : {}),
        onCheckpoint: (current) => store.saveCheckpoint(current),
      })
        .catch((error: unknown) => {
          emit({
            type: 'turn.failed',
            turnId: 'unknown',
            error: error instanceof Error ? error.message : String(error),
          });
        })
        .finally(() => {
          running = false;
          activeController = null;
          broadcast({ type: 'turn.idle' });
        });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/abort') {
      if (!activeController) {
        sendJson(res, 409, { error: '当前没有执行中的任务' });
        return;
      }
      activeController.abort();

      // 关键：仅 abort 信号不足以打断「正在等待用户审批」的工具调用——
      // 审批 Promise 会一直挂到 5 分钟超时，用户会以为中断没生效。
      // 因此必须主动把所有挂起的审批结算为拒绝。
      for (const [callId, resolveApproval] of [...pendingApprovals]) {
        resolveApproval(false);
        broadcast({ type: 'approval.cancelled', callId });
      }

      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/approve') {
      const body = await readJson(req);
      const callId = typeof body.callId === 'string' ? body.callId : '';
      const resolveApproval = pendingApprovals.get(callId);
      if (!resolveApproval) {
        sendJson(res, 404, { error: '该审批已失效' });
        return;
      }
      resolveApproval(body.allowed === true);
      sendJson(res, 200, { ok: true });
      return;
    }

    // 静态资源
    if (req.method === 'GET') {
      const path = url.pathname === '/' ? '/index.html' : url.pathname;
      const filePath = join(rendererDir, path);
      if (!filePath.startsWith(rendererDir)) {
        sendJson(res, 403, { error: 'forbidden' });
        return;
      }
      try {
        const content = await readFile(filePath);
        res.writeHead(200, { 'content-type': contentType(filePath) });
        res.end(content);
        return;
      } catch {
        sendJson(res, 404, { error: 'not found' });
        return;
      }
    }

    sendJson(res, 405, { error: 'method not allowed' });
  }

  server.listen(options.port, '127.0.0.1', () => {
    console.log(`once-harness desktop: http://127.0.0.1:${options.port}`);
    console.log(`工作目录: ${options.cwd}`);
    console.log(`Provider: ${bundle.provider.id}（${options.model}）`);
    console.log(`Shell: ${shell.kind} (${shell.executable})`);
  });
}

function createProvider(options: ServerOptions): { provider: Provider; model: string } {
  if (options.providerKind === 'openai') {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('使用 openai 需要设置 OPENAI_API_KEY');
    return {
      provider: new OpenAiProvider({
        apiKey,
        ...(process.env.OPENAI_BASE_URL ? { baseUrl: process.env.OPENAI_BASE_URL } : {}),
      }),
      model: options.model,
    };
  }

  if (options.providerKind === 'anthropic') {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error('使用 anthropic 需要设置 ANTHROPIC_API_KEY');
    return {
      provider: new AnthropicProvider({
        apiKey,
        ...(process.env.ANTHROPIC_BASE_URL ? { baseUrl: process.env.ANTHROPIC_BASE_URL } : {}),
      }),
      model: options.model,
    };
  }

  // Mock 模式：给一段通用脚本，让任意工作目录都能看到完整的工具调用链路与一次审批。
  // 第二步刻意选 bash（risk=ask），这样界面首次打开就能验证审批卡片是否正常工作。
  return {
    provider: new MockProvider({
      steps: [
        [
          { kind: 'text', text: '我先看看工作目录里有哪些 TypeScript 文件。' },
          { kind: 'tool', name: 'glob', input: { pattern: '**/*.ts', limit: 8 } },
        ],
        [
          { kind: 'text', text: '再执行一条无害命令，用来演示审批流程。' },
          { kind: 'tool', name: 'bash', input: { command: 'echo once-harness-desktop-ok' } },
        ],
        [{ kind: 'end', text: '演示结束：Mock 模式不会真实修改文件。接入真实 Provider 后可执行完整任务。' }],
      ],
      chunkDelayMs: 12,
    }),
    model: 'mock-1',
  };
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.trim().length === 0) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function contentType(filePath: string): string {
  switch (extname(filePath)) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

main().catch((error: unknown) => {
  console.error('启动失败：', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
