#!/usr/bin/env node
/**
 * 由 icon.svg 生成 macOS 的 .icns 与 Windows 的 .ico。
 *
 * 为什么需要脚本而不是手工导出：
 * 图标改动后要能一条命令重建全部尺寸，否则容易漏掉某个 @2x 变体，
 * 导致 Dock / 任务栏上糊掉，而这种问题在打包验证里看不出来。
 *
 * 依赖 macOS 自带工具（qlmanage 渲染 SVG、sips 缩放、iconutil 打 icns）。
 * **在 Windows 上无法运行**，因此生成的 .icns / .ico 必须提交进仓库，
 * Windows 打包机直接读取已生成的文件。
 *
 * 用法：node scripts/make-icons.mjs
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const BUILD_DIR = resolve('apps/desktop/build');
const SOURCE = join(BUILD_DIR, 'icon.svg');
const ICNS_OUT = join(BUILD_DIR, 'icon.icns');
const ICO_OUT = join(BUILD_DIR, 'icon.ico');

/** macOS iconset 要求的文件名与对应像素尺寸。 */
const ICNS_SIZES = [
  { name: 'icon_16x16.png', size: 16 },
  { name: 'icon_16x16@2x.png', size: 32 },
  { name: 'icon_32x32.png', size: 32 },
  { name: 'icon_32x32@2x.png', size: 64 },
  { name: 'icon_128x128.png', size: 128 },
  { name: 'icon_128x128@2x.png', size: 256 },
  { name: 'icon_256x256.png', size: 256 },
  { name: 'icon_256x256@2x.png', size: 512 },
  { name: 'icon_512x512.png', size: 512 },
  { name: 'icon_512x512@2x.png', size: 1024 },
];

/** Windows 资源管理器与任务栏会用到的尺寸。 */
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

function run(command, args, label) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${label} 失败：${result.stderr?.trim() || result.error?.message || '未知原因'}`);
  }
  return result.stdout ?? '';
}

/**
 * 手工拼 ICO 容器。
 *
 * ICO 结构简单：6 字节目录头 + 每张图 16 字节目录项 + 原始图像数据。
 * Vista 之后允许目录项直接内嵌 PNG，因此不必自己写 BMP 编码。
 * 用一个文件即可覆盖多尺寸，避免为 .ico 引入图像库。
 */
function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = icon
  header.writeUInt16LE(images.length, 4);

  const directory = Buffer.alloc(16 * images.length);
  let offset = header.length + directory.length;

  images.forEach((image, index) => {
    const entry = index * 16;
    // 256 在 ICO 里用 0 表示
    directory.writeUInt8(image.size >= 256 ? 0 : image.size, entry);
    directory.writeUInt8(image.size >= 256 ? 0 : image.size, entry + 1);
    directory.writeUInt8(0, entry + 2); // 调色板数量
    directory.writeUInt8(0, entry + 3); // reserved
    directory.writeUInt16LE(1, entry + 4); // color planes
    directory.writeUInt16LE(32, entry + 6); // bits per pixel
    directory.writeUInt32LE(image.data.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += image.data.length;
  });

  return Buffer.concat([header, directory, ...images.map((image) => image.data)]);
}

async function main() {
  if (process.platform !== 'darwin') {
    console.error('此脚本依赖 macOS 的 qlmanage / sips / iconutil，请在 macOS 上运行。');
    console.error('生成的 icon.icns 与 icon.ico 已提交进仓库，Windows 打包无需重新生成。');
    process.exitCode = 1;
    return;
  }

  if (!existsSync(SOURCE)) throw new Error(`找不到图标源文件：${SOURCE}`);

  const work = await mkdtemp(join(tmpdir(), 'oh-icon-'));
  try {
    // ---- 1. SVG -> 1024 PNG ----
    run('qlmanage', ['-t', '-s', '1024', '-o', work, SOURCE], 'SVG 渲染');
    const base = join(work, 'icon.svg.png');
    if (!existsSync(base)) throw new Error('qlmanage 未产出 PNG');
    console.log('  渲染 1024 基准图完成');

    // ---- 2. 生成 iconset ----
    const iconset = join(work, 'icon.iconset');
    await mkdir(iconset, { recursive: true });
    for (const { name, size } of ICNS_SIZES) {
      run('sips', ['-z', String(size), String(size), base, '--out', join(iconset, name)], `缩放 ${size}px`);
    }
    console.log(`  iconset 生成完成（${ICNS_SIZES.length} 个尺寸）`);

    // ---- 3. iconset -> icns ----
    run('iconutil', ['-c', 'icns', iconset, '-o', ICNS_OUT], '生成 icns');
    console.log(`  icon.icns 已生成`);

    // ---- 4. 生成 ico ----
    const images = [];
    for (const size of ICO_SIZES) {
      const out = join(work, `ico-${size}.png`);
      run('sips', ['-z', String(size), String(size), base, '--out', out], `生成 ico ${size}px`);
      images.push({ size, data: await readFile(out) });
    }
    await writeFile(ICO_OUT, buildIco(images));
    console.log(`  icon.ico 已生成（${ICO_SIZES.length} 个尺寸）`);

    const { statSync } = await import('node:fs');
    console.log(`\n  icon.icns  ${(statSync(ICNS_OUT).size / 1024).toFixed(0)} KB`);
    console.log(`  icon.ico   ${(statSync(ICO_OUT).size / 1024).toFixed(0)} KB`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`生成图标失败：${error.message}`);
  process.exitCode = 1;
});
