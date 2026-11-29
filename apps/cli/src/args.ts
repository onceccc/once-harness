/** CLI 参数解析：chat/run/session/serve/attach。插件包管理命令在 M2-09 加入。 */

export interface CommonOptions {
  yes: boolean;
  noConfig: boolean;
  plugins: string[];
  model?: string;
  cwd?: string;
  dataDir?: string;
  sessionId?: string;
}

export type CliCommand =
  | { kind: 'help' }
  | { kind: 'version' }
  | ({ kind: 'chat' } & CommonOptions)
  | ({ kind: 'run'; task: string } & CommonOptions)
  | ({ kind: 'session-list' } & CommonOptions)
  | ({ kind: 'session-resume'; resumeId: string; task?: string } & CommonOptions)
  | ({ kind: 'serve'; port?: number } & CommonOptions)
  | ({ kind: 'attach'; url: string; token?: string } & CommonOptions)
  | ({
      kind: 'plugin';
      action: 'list' | 'add' | 'remove' | 'enable' | 'disable' | 'reload';
      target?: string;
      force: boolean;
    } & CommonOptions)
  | { kind: 'keychain'; action: 'set' | 'get' | 'delete'; name: string };

export class UsageError extends Error {}

export function parseArgs(argv: readonly string[]): CliCommand {
  const positionals: string[] = [];
  const options: CommonOptions = { yes: false, noConfig: false, plugins: [] };
  let port: number | undefined;
  let token: string | undefined;
  let force = false;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === '--help' || arg === '-h') return { kind: 'help' };
    if (arg === '--version' || arg === '-v') return { kind: 'version' };
    if (arg === '--yes' || arg === '-y') {
      options.yes = true;
      continue;
    }
    if (arg === '--no-config') {
      options.noConfig = true;
      continue;
    }
    if (arg === '--force') {
      force = true;
      continue;
    }
    if (arg.startsWith('--model=')) {
      options.model = requireInline(arg, '--model');
      continue;
    }
    if (arg === '--model') {
      options.model = requireValue(argv, ++index, '--model');
      continue;
    }
    if (arg.startsWith('--cwd=')) {
      options.cwd = requireInline(arg, '--cwd');
      continue;
    }
    if (arg === '--cwd') {
      options.cwd = requireValue(argv, ++index, '--cwd');
      continue;
    }
    if (arg.startsWith('--data-dir=')) {
      options.dataDir = requireInline(arg, '--data-dir');
      continue;
    }
    if (arg === '--data-dir') {
      options.dataDir = requireValue(argv, ++index, '--data-dir');
      continue;
    }
    if (arg.startsWith('--session=')) {
      options.sessionId = requireInline(arg, '--session');
      continue;
    }
    if (arg === '--session') {
      options.sessionId = requireValue(argv, ++index, '--session');
      continue;
    }
    if (arg.startsWith('--port=')) {
      port = parsePort(requireInline(arg, '--port'));
      continue;
    }
    if (arg === '--port') {
      port = parsePort(requireValue(argv, ++index, '--port'));
      continue;
    }
    if (arg.startsWith('--token=')) {
      token = requireInline(arg, '--token');
      continue;
    }
    if (arg === '--token') {
      token = requireValue(argv, ++index, '--token');
      continue;
    }
    if (arg.startsWith('--plugin=')) {
      options.plugins.push(requireInline(arg, '--plugin'));
      continue;
    }
    if (arg === '--plugin') {
      options.plugins.push(requireValue(argv, ++index, '--plugin'));
      continue;
    }
    if (arg.startsWith('-')) throw new UsageError(`未知参数: ${arg}`);
    positionals.push(arg);
  }

  const command = positionals[0];
  if (!command) return { kind: 'help' };
  if (command === 'chat') {
    if (positionals.length > 1) throw new UsageError('chat 不接受位置参数');
    return { kind: 'chat', ...options };
  }
  if (command === 'run') {
    const task = positionals.slice(1).join(' ').trim();
    if (!task) throw new UsageError('run 需要任务文本，例如 once run "回显 hello"');
    return { kind: 'run', task, ...options };
  }
  if (command === 'serve') {
    if (positionals.length > 1) throw new UsageError('serve 不接受位置参数');
    if (token !== undefined) throw new UsageError('--token 仅用于 once attach');
    return { kind: 'serve', ...(port !== undefined ? { port } : {}), ...options };
  }
  if (command === 'attach') {
    const url = positionals[1];
    if (!url) throw new UsageError('attach 需要 WebSocket URL，例如 once attach ws://127.0.0.1:1234');
    if (positionals.length > 2) throw new UsageError('attach 只接受一个 URL');
    if (port !== undefined) throw new UsageError('--port 仅用于 once serve');
    return {
      kind: 'attach',
      url,
      ...(token !== undefined ? { token } : {}),
      ...options,
    };
  }
  if (command === 'plugin') {
    const action = positionals[1];
    if (
      action !== 'list' &&
      action !== 'add' &&
      action !== 'remove' &&
      action !== 'enable' &&
      action !== 'disable' &&
      action !== 'reload'
    ) {
      throw new UsageError('plugin 子命令只能是 list / add / remove / enable / disable / reload');
    }
    if (port !== undefined) throw new UsageError('--port 仅用于 once serve');
    if (token !== undefined) throw new UsageError('--token 仅用于 once attach');
    const target = positionals[2];
    if (action === 'list') {
      if (positionals.length > 2) throw new UsageError('plugin list 不接受位置参数');
      return { kind: 'plugin', action, force, ...options };
    }
    if (!target) throw new UsageError(`plugin ${action} 需要一个插件 id 或 npm 包说明符`);
    if (positionals.length > 3) throw new UsageError(`plugin ${action} 只接受一个目标`);
    return { kind: 'plugin', action, target, force, ...options };
  }
  if (command === 'keychain') {
    const action = positionals[1];
    if (action !== 'set' && action !== 'get' && action !== 'delete') {
      throw new UsageError('keychain 子命令只能是 set / get / delete');
    }
    const name = positionals[2];
    if (!name) throw new UsageError(`keychain ${action} 需要一个条目名，例如 ANTHROPIC_API_KEY`);
    if (positionals.length > 3) throw new UsageError(`keychain ${action} 只接受一个条目名`);
    return { kind: 'keychain', action, name };
  }
  if (command === 'session') {
    const sub = positionals[1];
    if (sub === 'list') {
      if (positionals.length > 2) throw new UsageError('session list 不接受位置参数');
      return { kind: 'session-list', ...options };
    }
    if (sub === 'resume') {
      const resumeId = positionals[2];
      if (!resumeId) throw new UsageError('session resume 需要会话 id');
      const task = positionals.slice(3).join(' ').trim();
      return {
        kind: 'session-resume',
        resumeId,
        ...(task ? { task } : {}),
        ...options,
      };
    }
    throw new UsageError('session 子命令只能是 list 或 resume');
  }
  throw new UsageError(`未知命令: ${command}`);
}

function parsePort(value: string): number {
  if (!/^\d+$/.test(value)) throw new UsageError('--port 必须是 0-65535 的整数');
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new UsageError('--port 必须是 0-65535 的整数');
  }
  return port;
}

function requireValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index];
  if (!value || value.startsWith('-')) throw new UsageError(`${flag} 需要一个值`);
  return value;
}

function requireInline(arg: string, flag: string): string {
  const value = arg.slice(flag.length + 1);
  if (!value || value.startsWith('-')) throw new UsageError(`${flag} 需要一个值`);
  return value;
}

export const HELP_TEXT = `once-harness CLI（M4）

用法:
  once chat [options]
  once run "<task>" [options]
  once session list [options]
  once session resume <id> ["<task>"] [options]
  once serve [--port <n>] [options]
  once attach <url> [--token <token>] [options]
  once plugin list|add <spec>|remove <id>|enable <id>|disable <id>|reload <id> [--force]
  once keychain set|get|delete <NAME>

选项:
  --yes                非交互模式：默认策略切到 allow（内核无旁路，高危仍拒绝）
  --model <id>         覆盖模型，格式 <providerId>/<modelId>，默认 mock/scripted
  --cwd <path>         工作目录，默认当前目录
  --data-dir <path>    数据目录，默认 ~/.once
  --session <id>       新建会话使用指定 id
  --plugin <path>      额外装载本地插件（可重复）
  --port <n>           serve 监听端口，0 表示随机（默认）
  --token <token>      attach 使用的握手 token；缺省读取 host.json
  --force              plugin disable/reload 时强制中止活跃 turn
  --no-config          不读取 ~/.once/config.json 与 .once/config.json
  -h, --help           显示帮助
  -v, --version        显示版本
`;
