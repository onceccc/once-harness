/** once keychain：系统钥匙串条目的最小管理入口（密钥不进 argv 与历史）。 */

import { DEFAULT_KEYCHAIN_SERVICE, keychainDelete, keychainGet, keychainSet } from '@once/platform';
import type { CliCommand } from './args.js';

export async function runKeychain(
  command: Extract<CliCommand, { kind: 'keychain' }>,
): Promise<void> {
  try {
    if (command.action === 'set') {
      const value = await readSecret();
      await keychainSet(command.name, value);
      process.stdout.write(`已保存 ${command.name} 到系统钥匙串（服务 ${DEFAULT_KEYCHAIN_SERVICE}）\n`);
      return;
    }
    if (command.action === 'get') {
      const value = await keychainGet(command.name);
      if (value === undefined) {
        process.stderr.write(`once: 钥匙串中没有 ${command.name}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(`${value}\n`);
      return;
    }
    const removed = await keychainDelete(command.name);
    process.stdout.write(removed ? `已删除 ${command.name}\n` : `钥匙串中没有 ${command.name}\n`);
  } catch (err) {
    process.stderr.write(`once: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

/** 终端下隐藏输入；管道下读整个 stdin（允许 echo -n KEY | once keychain set NAME）。 */
async function readSecret(): Promise<string> {
  const value = process.stdin.isTTY ? await promptHidden('密钥: ') : await readStdin();
  if (value.length === 0) throw new Error('密钥不能为空');
  return value;
}

/**
 * 自己处理 raw 输入，不依赖 readline 的内部字段：
 * raw mode 关闭终端回显，这里也不把字符写回屏幕。
 */
async function promptHidden(label: string): Promise<string> {
  const stdin = process.stdin;
  process.stdout.write(label);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume();
  const chars: string[] = [];

  return new Promise<string>((resolve, reject) => {
    const finish = (): void => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write('\n');
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n' || char === '\u0004') {
          finish();
          resolve(chars.join(''));
          return;
        }
        if (char === '\u0003') {
          finish();
          reject(new Error('已取消'));
          return;
        }
        if (char === '\u007f' || char === '\b') {
          chars.pop();
          continue;
        }
        if (char >= ' ') chars.push(char);
      }
    };
    stdin.on('data', onData);
  });
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}
