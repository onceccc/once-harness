/** 用 node:child_process 模拟 utilityProcess；用于测试与无 Electron 场景。 */

import { fork } from 'node:child_process';
import type { HostChild, HostChildFactory } from './supervisor.js';

export interface NodeHostChildOptions {
  /** 是否把宿主 stdout/stderr 转到当前进程；默认转发。 */
  forwardOutput?: boolean;
}

export function createNodeHostChildFactory(
  options: NodeHostChildOptions = {},
): HostChildFactory {
  const forward = options.forwardOutput !== false;
  return (entry, forkOptions) => {
    const child = fork(entry, [], {
      cwd: forkOptions.cwd,
      env: forkOptions.env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      execArgv: [],
    });
    if (forward) {
      child.stdout?.on('data', (chunk: Buffer) => process.stdout.write(chunk));
      child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk));
    }
    return {
      ...(child.pid !== undefined ? { pid: child.pid } : {}),
      postMessage(message: unknown) {
        if (child.connected) child.send(message as object);
      },
      onMessage(handler) {
        const listener = (message: unknown): void => handler(message);
        child.on('message', listener);
        return () => child.off('message', listener);
      },
      onExit(handler) {
        const listener = (code: number | null): void => handler(code);
        child.on('exit', listener);
        return () => child.off('exit', listener);
      },
      kill() {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      },
    };
  };
}
