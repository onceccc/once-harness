#!/usr/bin/env node
/**
 * 生产构建：把 TS 源码打成可直接运行的 ESM 单文件。
 *
 * 为什么需要：Electron 主进程无法直接执行 TypeScript；
 * 开发期靠 tsx 直跑没问题，但打包产物里不能依赖 tsx 与 tsconfig paths。
 *
 * 用 esbuild 而不是 tsc：需要的是「可运行产物」而非声明文件，
 * esbuild 顺带把 @once-harness/* 这些 workspace 包内联进单文件，
 * 避免打包后还要保留 node_modules 结构。
 */

import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';

const TARGETS = [
  { entry: 'apps/desktop/src/server.ts', out: 'apps/desktop/dist/server.mjs', label: 'desktop-server' },
  { entry: 'apps/cli/src/main.ts', out: 'apps/cli/dist/main.mjs', label: 'cli' },
];

async function bundle({ entry, out, label }) {
  await mkdir(dirname(out), { recursive: true });
  await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outfile: out,
    sourcemap: false,
    // 保留 Node 内置模块为外部依赖，其余全部内联
    external: ['node:*'],
    logLevel: 'warning',
    metafile: true,
  });

  const { size } = await stat(out);
  console.log(`  ${label.padEnd(16)} -> ${out}  (${(size / 1024).toFixed(0)} KB)`);
}

async function main() {
  console.log('清理旧产物');
  await rm('apps/desktop/dist', { recursive: true, force: true });
  await rm('apps/cli/dist', { recursive: true, force: true });

  console.log('打包');
  for (const target of TARGETS) await bundle(target);

  console.log('复制 renderer 静态资源');
  await cp('apps/desktop/renderer', 'apps/desktop/dist/renderer', { recursive: true });
  const files = await readdir('apps/desktop/dist/renderer');
  console.log(`  renderer: ${files.join(', ')}`);

  console.log('\n构建完成。');
}

main().catch((error) => {
  console.error(`构建失败：${error.message}`);
  process.exitCode = 1;
});
