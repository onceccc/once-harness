import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NOTES = fileURLToPath(new URL('../../../scripts/release-notes.mjs', import.meta.url));
const CHECKSUMS = fileURLToPath(new URL('../../../scripts/checksums.mjs', import.meta.url));

test('release-notes 识别 signed / unsigned 并列出产物', { timeout: 30_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'once-release-notes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'once-0.3.0-arm64.dmg'), 'dmg');
  await writeFile(join(dir, 'once-0.3.0-setup.exe'), 'exe');

  await writeFile(
    join(dir, 'signature-mac.txt'),
    'signature: signed\nnotarization.stapled: yes\ngatekeeper: accepted\n',
  );
  await writeFile(join(dir, 'signature-win.txt'), 'signature: Valid  once.exe\n');
  const signed = run(NOTES, ['v0.3.0', join(dir, 'notes-signed.md'), dir]);
  assert.equal(signed.status, 0, signed.stderr);
  const signedNotes = await readFile(join(dir, 'notes-signed.md'), 'utf8');
  assert.match(signedNotes, /签名状态：已签名/);
  assert.match(signedNotes, /once-0\.3\.0-arm64\.dmg/);
  assert.match(signedNotes, /SHA256SUMS\.txt/);

  await writeFile(join(dir, 'signature-win.txt'), 'signature: NotSigned  once.exe\n');
  const unsigned = run(NOTES, ['v0.3.0', join(dir, 'notes-unsigned.md'), dir]);
  assert.equal(unsigned.status, 0, unsigned.stderr);
  const unsignedNotes = await readFile(join(dir, 'notes-unsigned.md'), 'utf8');
  assert.match(unsignedNotes, /签名状态：未签名（降级构建）/);
});

test('checksums 生成稳定的 SHA256SUMS', { timeout: 30_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'once-checksums-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'once-0.3.0-arm64.dmg'), 'dmg-content');
  await writeFile(join(dir, 'once-0.3.0-setup.exe'), 'exe-content');
  await writeFile(join(dir, 'release-notes.md'), 'ignored');

  const result = run(CHECKSUMS, [dir]);
  assert.equal(result.status, 0, result.stderr);
  const sums = await readFile(join(dir, 'SHA256SUMS.txt'), 'utf8');
  const expectedDmg = createHash('sha256').update('dmg-content').digest('hex');
  const expectedExe = createHash('sha256').update('exe-content').digest('hex');
  assert.equal(
    sums,
    `${expectedDmg}  once-0.3.0-arm64.dmg\n${expectedExe}  once-0.3.0-setup.exe\n`,
  );
});

function run(script: string, args: string[]) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}
