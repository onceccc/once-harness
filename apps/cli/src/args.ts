/** CLI 参数解析：chat/run/session list/resume。插件包管理与协议命令在 M2 加入。 */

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
  | ({ kind: 'session-resume'; resumeId: string; task?: string } & CommonOptions);

export class UsageError extends Error {}

export function parseArgs(argv: readonly string[]): CliCommand {
  const positionals: string[] = [];
  const options: CommonOptions = { yes: false, noConfig: false, plugins: [] };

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

export const HELP_TEXT = `once-harness CLI（M1）

用法:
  once chat [options]
  once run "<task>" [options]
  once session list [options]
  once session resume <id> ["<task>"] [options]

选项:
  --yes                非交互模式：默认策略切到 allow（内核无旁路，高危仍拒绝）
  --model <id>         覆盖模型，格式 <providerId>/<modelId>，默认 mock/scripted
  --cwd <path>         工作目录，默认当前目录
  --data-dir <path>    数据目录，默认 ~/.once
  --session <id>       新建会话使用指定 id
  --plugin <path>      额外装载本地插件（可重复）
  --no-config          不读取 ~/.once/config.json 与 .once/config.json
  -h, --help           显示帮助
  -v, --version        显示版本
`;
