#!/usr/bin/env node
/** 生成 draft release 说明：版本、安装包、签名状态、变更列表与校验方式。 */

import { spawnSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME;
const outFile = process.argv[3] ?? 'release-notes.md';
const artifactDir = process.argv[4] ?? 'dist';

if (!tag || !/^v\d+\.\d+\.\d+/.test(tag)) {
  console.error(`release-notes: 无效 tag：${String(tag)}`);
  process.exit(1);
}
const version = tag.replace(/^v/, '');

const artifacts = (await readdir(artifactDir).catch(() => []))
  .filter((name) => /\.(dmg|exe)$/i.test(name))
  .sort();
const signatures = [];
for (const name of (await readdir(artifactDir).catch(() => [])).filter((name) => /^signature-.*\.txt$/.test(name))) {
  const text = (await readFile(join(artifactDir, name), 'utf8')).trim();
  signatures.push({ name, text });
}

const UNSIGNED = /signature:\s*(unsigned|notsigned|unknown|invalid|mismatch|nottrusted|hashmismatch)/i;
const signed = signatures.length > 0 && signatures.every((entry) => !UNSIGNED.test(entry.text));
const previous = previousTag(tag);
const changes = previous ? git(['log', '--no-merges', '--pretty=- %s', `${previous}..${tag}`]) : '';
const commits = changes.trim() === '' ? '（没有可用的变更列表）' : changes.trim();

const lines = [
  `# once ${version}`,
  '',
  '桌面与分发阶段的正式产物：dmg（macOS）与 NSIS（Windows）。',
  '',
  '## 安装',
  '',
  '- **macOS**：打开 dmg，把 `once.app` 拖到 Applications；首次运行若被 Gatekeeper 拦截，请在“系统设置 → 隐私与安全性”放行。',
  '- **Windows**：运行 `once-<version>-setup.exe`；SmartScreen 可能提示未知发布者。',
  '- 安装包与 `SHA256SUMS.txt` 一并提供，下载后请校验。',
  '',
  `## 签名状态：${signed ? '已签名' : '未签名（降级构建）'}`,
  '',
  ...(signatures.length > 0
    ? [
        '<details><summary>签名报告</summary>',
        '',
        '```text',
        ...signatures.map((entry) => `# ${entry.name}\n${entry.text}`),
        '```',
        '',
        '</details>',
      ]
    : ['没有签名报告；请视为 unsigned 降级构建。']),
  '',
  ...(signed
    ? ['产物已带开发者签名；macOS 已完成公证并 staple。']
    : ['本版本未使用证书签名，不冒充可信任发布；签名配置见 `docs/knowledge/signing.md`。']),
  '',
  '## 产物',
  '',
  ...(artifacts.length > 0 ? artifacts.map((name) => `- \`${name}\``) : ['- （没有找到 dmg/exe 产物）']),
  '',
  '## 变更',
  previous ? `相对 ${previous}：` : '变更列表：',
  '',
  commits,
  '',
  '## 校验',
  '',
  '```bash',
  'shasum -a 256 -c SHA256SUMS.txt   # macOS',
  'certutil -hashfile <file> SHA256  # Windows',
  '```',
  '',
  `commit: ${git(['rev-parse', 'HEAD']).trim() || 'unknown'}`,
  '',
];

await writeFile(outFile, `${lines.join('\n')}\n`);
console.log(`release-notes: ${outFile}（${tag}，${signed ? 'signed' : 'unsigned'}）`);

function previousTag(current) {
  const parent = git(['describe', '--tags', '--abbrev=0', `${current}^`]);
  if (parent.trim() !== '') return parent.trim();
  const tags = git(['tag', '--sort=-v:refname'])
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && line !== current);
  return tags[0] ?? '';
}

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  return result.status === 0 ? result.stdout : '';
}
