#!/usr/bin/env node
/** 把 workbench 模板与样式复制到 dist，供桌面 app://once 资产路由读取。 */

import { cp, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
const distDir = join(packageDir, 'dist');
await mkdir(distDir, { recursive: true });
for (const file of ['template.html', 'style.css']) {
  await cp(join(packageDir, 'assets', file), join(distDir, file));
}
console.log('ui-default assets: template.html + style.css');
