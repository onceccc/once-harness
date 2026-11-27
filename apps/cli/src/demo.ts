import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MockAction } from '@once-harness/provider-mock';

export interface DemoWorkspace {
  dir: string;
  steps: MockAction[][];
}

/**
 * 构造一个自包含的演示工作区。
 *
 * 目的：在没有真实仓库与 API 凭据的情况下，验证「读取 -> 精确编辑 -> 执行验证」这条闭环，
 * 同时覆盖参数校验、权限审批、工具结果回灌三个关键接缝。
 */
export async function createDemoWorkspace(): Promise<DemoWorkspace> {
  const dir = join(tmpdir(), `once-harness-demo-${Date.now().toString(36)}`);
  await mkdir(dir, { recursive: true });

  await writeFile(
    join(dir, 'greet.ts'),
    [
      'export function greet(name: string): string {',
      '  return `Hi ${name}`;',
      '}',
      '',
      'export const DEFAULT_NAME = "once";',
      '',
    ].join('\n'),
    'utf8',
  );

  // 用 .mjs 而非 .ts，避免为演示引入编译步骤。
  await writeFile(
    join(dir, 'check.mjs'),
    [
      "import { readFileSync } from 'node:fs';",
      "const source = readFileSync('greet.ts', 'utf8');",
      "if (!source.includes('Hello')) {",
      "  console.error('检查未通过：greet.ts 尚未改为 Hello');",
      '  process.exit(1);',
      '}',
      "console.log('检查通过：greet.ts 已改为 Hello');",
      '',
    ].join('\n'),
    'utf8',
  );

  const steps: MockAction[][] = [
    [
      { kind: 'text', text: '我先读取 greet.ts，确认当前实现。' },
      { kind: 'tool', name: 'read_file', input: { path: 'greet.ts' } },
    ],
    [
      { kind: 'text', text: '把问候语从 Hi 改成 Hello。' },
      {
        kind: 'tool',
        name: 'edit_file',
        input: { path: 'greet.ts', old_string: 'return `Hi ${name}`;', new_string: 'return `Hello ${name}`;' },
      },
    ],
    [
      { kind: 'text', text: '运行检查脚本验证改动。' },
      { kind: 'tool', name: 'bash', input: { command: 'node check.mjs' } },
    ],
    [{ kind: 'end', text: '已完成：问候语改为 Hello，检查脚本通过。' }],
  ];

  return { dir, steps };
}
