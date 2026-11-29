/** Electron utilityProcess 适配器：宿主崩溃不会带走窗口。 */

import { utilityProcess, type UtilityProcess } from 'electron';
import type { HostSupervisorLogger } from './supervisor.js';
import type { HostChild, HostChildFactory } from './supervisor.js';

export function createElectronHostChildFactory(
  logger?: HostSupervisorLogger,
): HostChildFactory {
  return (entry, options) => {
    const child: UtilityProcess = utilityProcess.fork(entry, [], {
      cwd: options.cwd,
      env: options.env,
      stdio: 'pipe',
      serviceName: 'once-harness-host',
    });
    child.stdout?.on('data', (chunk: Buffer) => logger?.info('[host] ' + chunk.toString('utf8').trimEnd()));
    child.stderr?.on('data', (chunk: Buffer) => logger?.warn('[host] ' + chunk.toString('utf8').trimEnd()));

    return {
      ...(child.pid !== undefined ? { pid: child.pid } : {}),
      postMessage(message: unknown) {
        try {
          child.postMessage(message);
        } catch {
          // 进程即将退出时通道可能已关闭。
        }
      },
      onMessage(handler) {
        const listener = (message: unknown): void => handler(message);
        child.on('message', listener);
        return () => child.off('message', listener);
      },
      onExit(handler) {
        const listener = (code: number): void => handler(code);
        child.on('exit', listener);
        return () => child.off('exit', listener);
      },
      kill() {
        child.kill();
      },
    } satisfies HostChild;
  };
}
