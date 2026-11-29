#!/usr/bin/env node
/**
 * electron-builder 包装：
 * - 去掉空字符串的签名环境变量（CI 中未配置的 secret 会以 "" 注入，
 *   electron-builder 会把空 CSC_LINK 当成证书路径并报 “... not a file”）。
 * - 显式 --publish never；发布由 .github/workflows/release.yml 负责。
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = dirname(dirname(fileURLToPath(import.meta.url)));
const target = process.argv[2] ?? 'dir';
if (!['dir', 'mac', 'win'].includes(target)) {
  console.error(`用法: pack.mjs <dir|mac|win>`);
  process.exit(2);
}

const signingVars = [
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'WIN_CSC_LINK',
  'WIN_CSC_KEY_PASSWORD',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
  'APPLE_KEYCHAIN',
  'APPLE_KEYCHAIN_PROFILE',
];
const env = { ...process.env };
for (const name of signingVars) {
  if (env[name] === '') delete env[name];
}

const args =
  target === 'mac'
    ? ['--mac', 'dmg']
    : target === 'win'
      ? ['--win', 'nsis']
      : ['--dir'];
args.push('--publish', 'never', '--config', 'electron-builder.yml');

const cli = createRequire(import.meta.url).resolve('electron-builder/cli.js');
console.log(`pack: ${target}（签名变量 ${signingVars.filter((name) => env[name]).join(', ') || '无'}）`);
const child = spawn(process.execPath, [cli, ...args], {
  cwd: desktopDir,
  env,
  stdio: 'inherit',
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
