import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { currentPlatform, isProcessAlive, killTree } from '@once/platform';

const fixture = fileURLToPath(new URL('./fixtures/tree-parent.mjs', import.meta.url));

test('killTree 拒绝无效 pid', async () => {
  for (const pid of [0, -1, 1.5, Number.NaN]) {
    const result = await killTree(pid);
    assert.equal(result.ok, false);
  }
});

test('killTree 对已退出进程返回成功', async () => {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
  await once(child, 'exit');
  const pid = child.pid;
  assert.ok(pid);
  const result = await killTree(pid);
  assert.equal(result.ok, true, result.error);
});

test('killTree 终止父进程及其孙进程', { timeout: 20_000 }, async () => {
  const detached = currentPlatform() !== 'win32';
  const parent = spawn(process.execPath, [fixture], {
    detached,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  let grandchildPid: number | undefined;

  try {
    grandchildPid = Number((await firstLine(parent)).trim());
    assert.ok(parent.pid);
    assert.ok(grandchildPid > 0);
    assert.equal(isProcessAlive(parent.pid), true);
    assert.equal(isProcessAlive(grandchildPid), true);

    const result = await killTree(parent.pid);
    assert.equal(result.ok, true, result.error);
    await waitUntilDead([parent.pid, grandchildPid], 5000);
    assert.equal(isProcessAlive(parent.pid), false);
    assert.equal(isProcessAlive(grandchildPid), false);
  } finally {
    if (parent.pid && isProcessAlive(parent.pid)) {
      await killTree(parent.pid, { signal: 'SIGKILL' });
    }
    if (grandchildPid && isProcessAlive(grandchildPid)) {
      await killTree(grandchildPid, { signal: 'SIGKILL' });
    }
  }
});

function firstLine(proc: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const cleanup = (): void => {
      proc.stdout?.off('data', onData);
      proc.off('exit', onExit);
    };
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8');
      const newline = buffer.indexOf('\n');
      if (newline >= 0) {
        cleanup();
        resolve(buffer.slice(0, newline));
      }
    };
    const onExit = (code: number | null): void => {
      cleanup();
      reject(new Error(`子进程提前退出: ${String(code)}`));
    };
    proc.stdout?.on('data', onData);
    proc.on('exit', onExit);
  });
}

async function waitUntilDead(pids: readonly number[], timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (pids.some((pid) => isProcessAlive(pid))) {
    if (Date.now() > deadline) {
      throw new Error(`等待进程退出超时: ${pids.filter((pid) => isProcessAlive(pid)).join(', ')}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
