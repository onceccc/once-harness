#!/usr/bin/env node
/**
 * 报告打包产物的签名/公证状态。
 * 默认只报告；带 --require-signed 时，未签名或未公证以退出码 1 失败。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(desktopDir, '.stage', 'out');
const requireSigned = process.argv.includes('--require-signed');
const outputIndex = process.argv.indexOf('--output');
const outputPath = outputIndex >= 0 ? process.argv[outputIndex + 1] : undefined;
const reportLines = [];

let ok = true;
let found = false;

if (process.platform === 'darwin') {
  const app = await findApp(outDir);
  if (!app) {
    console.error(`signature: 找不到 once.app（${outDir}）`);
    process.exit(1);
  }
  found = true;
  const info = capture('codesign', ['-dv', '--verbose=4', app]);
  const text = `${info.stdout}\n${info.stderr}`;
  const authorities = [...text.matchAll(/^Authority=(.+)$/gm)].map((match) => match[1]);
  const signed = authorities.some((authority) => authority.startsWith('Developer ID Application'));
  const verified = capture('codesign', ['--verify', '--deep', '--strict', app]).status === 0;
  const stapled = capture('xcrun', ['stapler', 'validate', app]).status === 0;
  const gatekeeper = capture('spctl', ['--assess', '--type', 'execute', '-vv', app]).status === 0;

  report(`signature: ${signed ? 'signed' : 'unsigned'}`);
  if (authorities.length > 0) report(`signature.authority: ${authorities.join(' -> ')}`);
  report(`signature.verify: ${verified ? 'pass' : 'fail'}`);
  report(`notarization.stapled: ${stapled ? 'yes' : 'no'}`);
  report(`gatekeeper: ${gatekeeper ? 'accepted' : 'rejected'}`);

  if (!signed || !verified || !stapled || !gatekeeper) ok = false;
} else if (process.platform === 'win32') {
  const targets = await findWindowsTargets(outDir);
  if (targets.length === 0) {
    console.error(`signature: 找不到 exe/setup（${outDir}）`);
    process.exit(1);
  }
  found = true;
  for (const target of targets) {
    const result = signerOf(target);
    report(`signature: ${result.status}  ${target}`);
    if (result.subject) report(`signature.subject: ${result.subject}`);
    if (result.status !== 'Valid') ok = false;
  }
} else {
  console.error(`signature: 不支持的平台 ${process.platform}`);
  process.exit(1);
}

if (!found) ok = false;
if (!ok) {
  report(
    `signature: ${requireSigned ? '缺少有效签名/公证' : 'unsigned（降级构建，签名与公证需要证书 secrets）'}`,
  );
} else {
  report('signature: 全部产物签名/公证有效');
}

if (outputPath) {
  await writeFile(outputPath, `${reportLines.join('\n')}\n`);
}
if (!ok && requireSigned) process.exit(1);

function report(line) {
  console.log(line);
  reportLines.push(line);
}

function capture(command, args) {
  return spawnSync(command, args, { encoding: 'utf8' });
}

function signerOf(path) {
  const escaped = path.replace(/'/g, "''");
  const script =
    `$s = Get-AuthenticodeSignature -LiteralPath '${escaped}'; ` +
    `Write-Output ('STATUS=' + $s.Status); ` +
    `if ($s.SignerCertificate) { Write-Output ('SUBJECT=' + $s.SignerCertificate.Subject) }`;
  for (const command of ['pwsh', 'powershell.exe']) {
    const result = spawnSync(command, ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
    });
    if (result.error && result.error.code === 'ENOENT') continue;
    // Windows PowerShell 重定向可能是 UTF-16LE；去掉 NUL 后仍可解析 ASCII 状态行。
    const text = `${result.stdout ?? ''}`.replace(/\u0000/g, '').replace(/^\uFEFF/, '');
    const status = /^STATUS=(.+)$/m.exec(text)?.[1]?.trim();
    if (status) {
      const subject = /^SUBJECT=(.+)$/m.exec(text)?.[1]?.trim() ?? '';
      return { status, subject };
    }
    break;
  }
  return { status: 'Unknown', subject: '' };
}

async function findApp(dir) {
  for (const entry of await safeReaddir(dir)) {
    if (!entry.startsWith('mac')) continue;
    const app = join(dir, entry, 'once.app');
    if (existsSync(app)) return app;
  }
  return undefined;
}

async function findWindowsTargets(dir) {
  const targets = [];
  for (const entry of await safeReaddir(dir)) {
    const full = join(dir, entry);
    if (entry === 'win-unpacked') {
      const exe = join(full, 'once.exe');
      if (existsSync(exe)) targets.push(exe);
    } else if (entry.endsWith('-setup.exe')) {
      targets.push(full);
    }
  }
  return targets;
}

async function safeReaddir(dir) {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() || entry.name.endsWith('-setup.exe'))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}
