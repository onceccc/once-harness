import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeUtf8,
  decodeUtf8Lossy,
  detectEol,
  EncodingError,
  encodeUtf8,
  normalizeToEol,
  preserveEol,
  utf8Env,
} from '@once/platform';

test('detectEol 以第一个换行符为准', () => {
  assert.equal(detectEol('a\r\nb'), '\r\n');
  assert.equal(detectEol('a\nb'), '\n');
  assert.equal(detectEol('a\nb\r\nc'), '\n');
  assert.equal(detectEol('a\r\nb\nc'), '\r\n');
  assert.equal(detectEol('no newline'), '\n');
  assert.equal(detectEol(''), '\n');
});

test('normalizeToEol 处理 CRLF、孤立 CR 与 LF', () => {
  assert.equal(normalizeToEol('a\r\nb\nc\rd', '\n'), 'a\nb\nc\nd');
  assert.equal(normalizeToEol('a\nb', '\r\n'), 'a\r\nb');
});

test('preserveEol 让编辑后的内容沿用原文件换行', () => {
  assert.equal(preserveEol('a\r\nb', 'a\nb\nc'), 'a\r\nb\r\nc');
  assert.equal(preserveEol('a\nb', 'a\r\nb\r\nc'), 'a\nb\nc');
});

test('严格 UTF-8 解码拒绝非法字节，宽容解码使用替换符', () => {
  const bytes = encodeUtf8('你好');
  assert.equal(bytes.length, 6);
  assert.equal(decodeUtf8(bytes), '你好');
  assert.equal(decodeUtf8(encodeUtf8('\uFEFF你好')), '\uFEFF你好');
  assert.throws(() => decodeUtf8(new Uint8Array([0xff])), EncodingError);
  assert.equal(decodeUtf8Lossy(new Uint8Array([0xff])), '�');
});

test('utf8Env 不修改调用方对象，并补齐 UTF-8 环境', () => {
  const base: NodeJS.ProcessEnv = { FOO: 'bar' };
  const posix = utf8Env({ base, platform: 'darwin' });
  assert.equal(posix.FOO, 'bar');
  assert.equal(posix.PYTHONUTF8, '1');
  assert.equal(posix.PYTHONIOENCODING, 'utf-8');
  assert.equal(posix.LANG, 'en_US.UTF-8');
  assert.equal(base.LANG, undefined);
  assert.equal(base.PYTHONUTF8, undefined);

  const windows = utf8Env({ base: {}, platform: 'win32' });
  assert.equal(windows.LANG, undefined);
  assert.equal(windows.PYTHONUTF8, '1');

  const existing = utf8Env({ base: { LANG: 'ja_JP.UTF-8' }, platform: 'darwin' });
  assert.equal(existing.LANG, 'ja_JP.UTF-8');
});
