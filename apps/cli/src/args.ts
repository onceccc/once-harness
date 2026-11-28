/** M0 CLI 参数解析：once chat / once run。插件与协议命令在 M2 加入。 */

export interface CommonOptions {
  yes: boolean;
  model?: string;
  cwd?: string;
}

export type CliCommand =
  | { kind: 'help' }
  | { kind: 'version' }
  | ({ kind: 'chat' } & CommonOptions)
  | ({ kind: 'run'; task: string } & CommonOptions);

export class UsageError extends Error {}

export function parseArgs(argv: readonly string[]): CliCommand {
  const positionals: string[] = [];
  const options: CommonOptions = { yes: false };

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === '--help' || arg === '-h') return { kind: 'help' };
    if (arg === '--version' || arg === '-v') return { kind: 'version' };
    if (arg === '--yes' || arg === '-y') {
      options.yes = true;
      continue;
    }
    if (arg.startsWith('--model=')) {
      options.model = arg.slice('--model='.length);
      continue;
    }
    if (arg === '--model') {
      options.model = requireValue(argv, ++index, '--model');
      continue;
    }
    if (arg.startsWith('--cwd=')) {
      options.cwd = arg.slice('--cwd='.length);
      continue;
    }
    if (arg === '--cwd') {
      options.cwd = requireValue(argv, ++index, '--cwd');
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
  throw new UsageError(`未知命令: ${command}`);
}

function requireValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index];
  if (!value || value.startsWith('-')) throw new UsageError(`${flag} 需要一个值`);
  return value;
}

export const HELP_TEXT = `once-harness CLI（M0）

用法:
  once chat [--yes] [--model <id>] [--cwd <path>]
  once run "<task>" [--yes] [--model <id>] [--cwd <path>]

选项:
  --yes          非交互模式：策略插件切到 allow（内核无 --yes 旁路）
  --model <id>   覆盖模型，格式 <providerId>/<modelId>，默认 mock/scripted
  --cwd <path>   工作目录，默认当前目录
  -h, --help     显示帮助
  -v, --version  显示版本
`;
