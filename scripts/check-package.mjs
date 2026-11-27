#!/usr/bin/env node
/**
 * 打包产物存在性检查。
 *
 * electron-builder 在「产物缺失」时未必返回非零码（例如 target 被配置覆盖），
 * 所以这里显式断言关键文件存在，避免 CI 绿灯但实际没打出包。
 */

import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const isWindows = process.platform === 'win32';

const expectations = isWindows
  ? [
      { path: 'release/win-unpacked', kind: 'dir', label: 'Windows 解包目录' },
      { path: join('release/win-unpacked', 'once-harness.exe'), kind: 'file', label: '主程序' },
      { path: join('release/win-unpacked', 'resources', 'app.asar'), kind: 'file', label: 'asar 包' },
    ]
  : [
      { path: 'release/mac', kind: 'dir', label: 'macOS 产物目录' },
      {
        path: join('release/mac', 'once-harness.app', 'Contents', 'Resources', 'app.asar'),
        kind: 'file',
        label: 'asar 包',
      },
    ];

let failed = false;

for (const item of expectations) {
  const exists = existsSync(item.path);
  if (!exists) {
    console.error(`[check-package] 缺失 ${item.label}：${item.path}`);
    failed = true;
    continue;
  }

  const stat = statSync(item.path);
  if (item.kind === 'file') {
    console.log(`[check-package] ${item.label}: ${item.path} (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
  } else {
    console.log(`[check-package] ${item.label}: ${item.path}`);
  }
}

if (failed) {
  console.error('[check-package] 打包产物不完整');
  process.exitCode = 1;
} else {
  console.log('[check-package] 打包产物完整');
}
