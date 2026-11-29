#!/usr/bin/env node
/**
 * 报告打包产物的签名/公证状态。
 * 默认只报告；带 --require-signed 时，未签名或未公证以退出码 1 失败。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(desktopDir, '.stage', 'out');
const requireSigned = process.argv.includes('--require-signed');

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

  console.log(`signature: ${signed ? 'signed' : 'unsigned'}`);
  if (authorities.length > 0) console.log(`signature.authority: ${authorities.join(' -> ')}`);
  console.log(`signature.verify: ${verified ? 'pass' : 'fail'}`);
  console.log(`notarization.stapled: ${stapled ? 'yes' : 'no'}`);
  console.log(`gatekeeper: ${gatekeeper ? 'accepted' : 'rejected'}`);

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
    console.log(`signature: ${result.status}  ${target}`);
    if (result.subject) console.log(`signature.subject: ${result.subject}`);
    if (result.status !== 'Valid') ok = false;
  }
} else {
  console.error(`signature: 不支持的平台 ${process.platform}`);
  process.exit(1);
}

if (!found) ok = false;
if (!ok) {
  console.log(
    `signature: ${requireSigned ? '缺少有效签名/公证' : 'unsigned（降级构建，签名与公证需要证书 secrets）'}`,
  );
  if (requireSigned) process.exit(1);
} else {
  console.log('signature: 全部产物签名/公证有效');
}

function capture(command, args) {
  return spawnSync(command, args, { encoding: 'utf8' });
}

function signerOf(path) {
  const escaped = path.replace(/'/g, "''");
  const script = `$s = Get-AuthenticodeSignature -LiteralPath '${escaped}'; ` +
    `[pscustomobject]@{ Status = $s.Status.ToString(); Subject = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { '' } } ` +
    '| ConvertTo-Json -Compress';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
  });
  try {
    const parsed = JSON.parse(result.stdout.trim());
    return { status: parsed.Status ?? 'Unknown', subject: parsed.Subject ?? '' };
  } catch {
    return { status: 'Unknown', subject: '' };
  }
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
