#!/usr/bin/env node
/** CLI 冒烟：默认发行版闭环、审批放行、session list / resume。 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cli = join(root, 'apps/cli/dist/main.js');

if (!existsSync(cli)) {
  console.error(`找不到 CLI 产物: ${cli}。请先运行 npm run build。`);
  process.exit(1);
}

const dataDir = await mkdtemp(join(tmpdir(), 'once-smoke-'));
const common = ['--yes', '--no-config', '--data-dir', dataDir];

const cases = [
  {
    name: 'echo 闭环',
    args: ['run', 'hello', '--session', 'smoke-echo', ...common],
    expect: ['⚙ echo', 'hello', '已完成工具调用'],
  },
  {
    name: '写入审批放行路径',
    args: ['run', 'write: demo content', '--session', 'smoke-write', ...common],
    expect: ['⚙ demo_write', '已模拟写入 demo.txt', 'demo content'],
  },
  {
    name: 'session list',
    args: ['session', 'list', '--no-config', '--data-dir', dataDir],
    expect: ['smoke-echo', 'smoke-write', 'UPDATED'],
  },
  {
    name: 'session resume + 继续对话',
    args: ['session', 'resume', 'smoke-echo', 'hello again', ...common],
    expect: ['恢复会话 smoke-echo', '⚙ echo', 'hello again'],
  },
  {
    name: 'plugin list',
    args: ['plugin', 'list', '--no-config', '--data-dir', dataDir],
    expect: ['@once/plugin-tools-fs', '@once/plugin-store-jsonl', 'active', 'builtin'],
  },
];

let failed = 0;

try {
  for (const testCase of cases) {
    const result = spawnSync(process.execPath, [cli, ...testCase.args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 60_000,
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    const missing = testCase.expect.filter((needle) => !output.includes(needle));
    if (result.status !== 0 || missing.length > 0) {
      failed++;
      console.error(`✗ ${testCase.name}`);
      if (result.status !== 0) console.error(`  退出码: ${result.status}`);
      if (missing.length > 0) console.error(`  缺少输出: ${missing.join('、')}`);
      console.error(output.trim().split('\n').map((line) => `  | ${line}`).join('\n'));
    } else {
      console.log(`✓ ${testCase.name}`);
    }
  }
} finally {
  await rm(dataDir, { recursive: true, force: true });
}

if (failed > 0) process.exit(1);
console.log('smoke: CLI 闭环与会话恢复通过');
