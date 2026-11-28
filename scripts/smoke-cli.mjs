#!/usr/bin/env node
/** CLI 冒烟：真实子进程完成「文本 → 工具 → 回灌 → 最终文本」，含审批放行路径。 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cli = join(root, 'apps/cli/dist/main.js');

if (!existsSync(cli)) {
  console.error(`找不到 CLI 产物: ${cli}。请先运行 npm run build。`);
  process.exit(1);
}

const cases = [
  {
    name: 'echo 闭环',
    args: ['run', 'hello', '--yes'],
    expect: ['⚙ echo', 'hello', '已完成工具调用'],
  },
  {
    name: '审批放行路径（--yes 走策略 allow）',
    args: ['run', 'write: demo content', '--yes'],
    expect: ['⚙ demo_write', '已模拟写入 demo.txt', 'demo content'],
  },
];

let failed = 0;

for (const testCase of cases) {
  const result = spawnSync(process.execPath, [cli, ...testCase.args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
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

if (failed > 0) process.exit(1);
console.log('smoke: CLI 闭环通过');
