#!/usr/bin/env node
/**
 * 打包 staging：把桌面产物与工作区依赖复制成自包含目录。
 * electron-builder 不再面对 workspace symlink，packaged 应用的模块解析与开发态一致。
 */

import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = dirname(dirname(desktopDir));
const stageDir = join(desktopDir, '.stage');
const appDir = join(stageDir, 'app');
const modulesDir = join(appDir, 'node_modules');

await rm(stageDir, { recursive: true, force: true });
await mkdir(appDir, { recursive: true });

for (const dir of ['dist', 'runtime', 'renderer', 'plugin-docs']) {
  if (!(await isDirectory(join(desktopDir, dir)))) {
    throw new Error(`staging 缺少 ${dir}，请先在仓库根目录运行 npm run build`);
  }
  await cp(join(desktopDir, dir), join(appDir, dir), { recursive: true });
}

const desktopPackage = JSON.parse(await readFile(join(desktopDir, 'package.json'), 'utf8'));
const rawVersion = process.env.ONCE_DESKTOP_VERSION ?? desktopPackage.version;
const version = rawVersion.replace(/^v/, '');
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error(`ONCE_DESKTOP_VERSION 不是合法 semver：${rawVersion}`);
}
await writeFile(
  join(appDir, 'package.json'),
  `${JSON.stringify(
    {
      name: 'once',
      productName: 'once',
      version,
      description: desktopPackage.description,
      main: 'dist/main.js',
      type: 'module',
      author: { name: 'once' },
      license: 'MIT',
    },
    null,
    2,
  )}\n`,
);

let packages = 0;
for (const area of ['packages', 'plugins']) {
  const areaDir = join(repoRoot, area);
  for (const entry of await readdir(areaDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sourceDir = join(areaDir, entry.name);
    const manifestPath = join(sourceDir, 'package.json');
    if (!(await isFile(manifestPath))) continue;
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (manifest.name === '@once/desktop') continue;
    const targetDir = join(modulesDir, ...manifest.name.split('/'));
    await mkdir(targetDir, { recursive: true });
    await cp(manifestPath, join(targetDir, 'package.json'));
    const distDir = join(sourceDir, 'dist');
    if (await isDirectory(distDir)) {
      await cp(distDir, join(targetDir, 'dist'), { recursive: true });
    }
    const license = join(sourceDir, 'LICENSE');
    if (await isFile(license)) await cp(license, join(targetDir, 'LICENSE'));
    packages += 1;
  }
}

// ws 是唯一的第三方运行时依赖（@once/protocol）。
const wsSource = join(repoRoot, 'node_modules', 'ws');
if (!(await isDirectory(wsSource))) {
  throw new Error('缺少 node_modules/ws，请先 npm install');
}
await cp(wsSource, join(modulesDir, 'ws'), { recursive: true });

await writeFile(
  join(stageDir, 'MANIFEST'),
  `packages: ${packages}\nws: ${join(modulesDir, 'ws')}\n`,
);
console.log(`stage: ${appDir}（${packages} 个 workspace 包 + ws，版本 ${version}）`);

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
