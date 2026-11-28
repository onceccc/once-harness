import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve, win32 } from 'node:path';
import { PathEscapeError, resolveWithin, toLongPath } from '@once/platform';

const root = resolve('platform-test-root');

test('resolveWithin 允许根内路径、绝对路径与根本身', () => {
  assert.equal(resolveWithin(root, '.'), root);
  assert.equal(resolveWithin(root, root), root);
  assert.equal(resolveWithin(root, join('src', 'a.ts')), join(root, 'src', 'a.ts'));
  assert.equal(resolveWithin(root, resolve(root, 'src', 'b.ts')), resolve(root, 'src', 'b.ts'));
});

test('resolveWithin 拒绝父目录与外部绝对路径', () => {
  assert.throws(() => resolveWithin(root, '..'), PathEscapeError);
  assert.throws(() => resolveWithin(root, join('..', 'outside')), PathEscapeError);
  assert.throws(() => resolveWithin(root, resolve(root, '..', 'outside')), PathEscapeError);
  assert.equal(resolveWithin(root, '..foo'), join(root, '..foo'));
});

test('toLongPath 仅处理 Windows 超长绝对路径', () => {
  const short = win32.join('C:\\', 'Windows', 'System32');
  assert.equal(toLongPath(short, { platform: 'win32' }), short);
  assert.equal(toLongPath(short, { platform: 'darwin' }), short);

  const long = `C:\\${'a'.repeat(300)}`;
  const prefixed = toLongPath(long, { platform: 'win32' });
  assert.equal(prefixed, `\\\\?\\${long}`);
  assert.equal(toLongPath(prefixed, { platform: 'win32' }), prefixed);

  const unc = `\\\\server\\share\\${'b'.repeat(300)}`;
  assert.equal(toLongPath(unc, { platform: 'win32' }), `\\\\?\\UNC\\${unc.slice(2)}`);

  const forwardSlashes = `C:/${'c'.repeat(300)}`;
  assert.equal(
    toLongPath(forwardSlashes, { platform: 'win32' }),
    `\\\\?\\C:\\${'c'.repeat(300)}`,
  );

  assert.equal(toLongPath(`relative/${'d'.repeat(300)}`, { platform: 'win32' }), `relative/${'d'.repeat(300)}`);
  assert.equal(toLongPath(long, { platform: 'win32', maxLength: 500 }), long);
});
