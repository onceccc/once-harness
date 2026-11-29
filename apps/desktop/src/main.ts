/**
 * Electron main：窗口、宿主监管与崩溃恢复。
 * main 不承载业务协议；渲染层直接连宿主 WebSocket，只通过 preload 取启动信息。
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { PROTOCOL_VERSION } from '@once/protocol';
import { createElectronHostChildFactory } from './electron-child.js';
import { guardWebContents } from './security.js';
import { HostSupervisor, type HostSupervisorSnapshot } from './supervisor.js';
import { createMainWindow } from './window.js';

const SMOKE = process.env['ONCE_DESKTOP_SMOKE'] === '1' || process.argv.includes('--smoke');
const DATA_DIR = process.env['ONCE_DESKTOP_DATA_DIR'] ?? join(homedir(), '.once');

if (SMOKE) app.disableHardwareAcceleration();

const logger = {
  info: (message: string, detail?: unknown) => console.log(`[once:desktop] ${message}`, detail ?? ''),
  warn: (message: string, detail?: unknown) => console.warn(`[once:desktop] ${message}`, detail ?? ''),
  error: (message: string, detail?: unknown) => console.error(`[once:desktop] ${message}`, detail ?? ''),
};

let mainWindow: BrowserWindow | undefined;
let supervisor: HostSupervisor | undefined;
let quitting = false;

const hasLock = SMOKE || app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app
    .whenReady()
    .then(start)
    .catch((err: unknown) => {
      logger.error('桌面启动失败', errorMessage(err));
      app.exit(1);
    });
}

async function start(): Promise<void> {
  hardenSession();
  app.on('web-contents-created', (_event, contents) => {
    guardWebContents(contents);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    void stopHost().finally(() => app.quit());
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openWindow();
  });

  ipcMain.handle('once:bootstrap', () => bootstrap());
  openWindow();
  startHost();

  if (SMOKE) void runSmoke();
}

function openWindow(): BrowserWindow {
  const window = createMainWindow(app.getAppPath(), !SMOKE);
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = undefined;
  });
  mainWindow = window;
  return window;
}

function hardenSession(): void {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);
}

function startHost(): void {
  const created = new HostSupervisor({
    entry: join(app.getAppPath(), 'runtime', 'host-entry.cjs'),
    fork: createElectronHostChildFactory(logger),
    env: {
      ...process.env,
      ONCE_DESKTOP_DATA_DIR: DATA_DIR,
      ONCE_DESKTOP_CWD: process.cwd(),
    },
    cwd: app.getAppPath(),
    logger,
    onState: (snapshot) => broadcast(snapshot),
  });
  supervisor = created;
  broadcast(created.snapshot());
  created.start().catch((err: unknown) => {
    logger.error('宿主未能启动', errorMessage(err));
  });
}

async function stopHost(): Promise<void> {
  if (!supervisor) return;
  try {
    await supervisor.stop();
  } catch (err) {
    logger.warn('停止宿主时出错', errorMessage(err));
  }
}

function bootstrap(): unknown {
  return {
    protocolVersion: PROTOCOL_VERSION,
    appVersion: app.getVersion(),
    dataDir: DATA_DIR,
    host: supervisor?.snapshot() ?? { state: 'stopped', restarts: 0 },
  };
}

function broadcast(snapshot: HostSupervisorSnapshot): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('once:host-state', snapshot);
  }
}

// ---- smoke：启动、渲染层连接、宿主崩溃、重启后重连 ----

async function runSmoke(): Promise<void> {
  const timer = setTimeout(() => {
    logger.error('desktop smoke 超时');
    void finishSmoke(1);
  }, 120_000);
  try {
    const window = await waitForWindow();
    const first = await waitForReady(30_000);
    await waitForRenderer(window, (status) => status.connected === true, 20_000);

    const isolation = (await window.webContents.executeJavaScript(
      `({
        requireType: typeof require,
        moduleType: typeof module,
        protocol: location.protocol,
        bridge: Object.keys(window.once ?? {}).sort(),
      })`,
    )) as { requireType: string; moduleType: string; protocol: string; bridge: string[] };
    if (isolation.requireType !== 'undefined' || isolation.moduleType !== 'undefined') {
      throw new Error(`渲染层仍可访问 Node：${JSON.stringify(isolation)}`);
    }
    if (isolation.protocol !== 'file:') {
      throw new Error(`渲染层未从本地文件加载：${isolation.protocol}`);
    }
    if (isolation.bridge.join(',') !== 'bootstrap,onHostState') {
      throw new Error(`preload 暴露了意外的 API：${isolation.bridge.join(',')}`);
    }

    if (first.pid === undefined) throw new Error('宿主没有 pid，无法模拟崩溃');
    process.kill(first.pid, 'SIGKILL');
    const second = await waitForReady(30_000, (endpoint) => endpoint.pid !== first.pid);
    await waitForRenderer(
      window,
      (status) => status.connected === true && status.hostPid === second.pid,
      20_000,
    );

    const status = await readStatus(window);
    const snapshot = supervisor?.snapshot();
    if (snapshot?.state !== 'ready' || snapshot.restarts < 1) {
      throw new Error(`重启计数异常：${JSON.stringify(snapshot)}`);
    }
    if (!status || status.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(`渲染层协议版本异常：${JSON.stringify(status)}`);
    }
    clearTimeout(timer);
    logger.info(
      `desktop smoke: PASS（host pid ${first.pid} → ${second.pid}，重启 ${snapshot.restarts} 次，插件 ${status.pluginCount}）`,
    );
    await finishSmoke(0);
  } catch (err) {
    clearTimeout(timer);
    logger.error(`desktop smoke 失败：${errorMessage(err)}`);
    await finishSmoke(1);
  }
}

async function finishSmoke(code: number): Promise<void> {
  await stopHost();
  app.exit(code);
}

async function waitForWindow(): Promise<BrowserWindow> {
  const window = await waitFor(() => mainWindow, 15_000, '窗口未创建');
  if (window.webContents.isLoading()) {
    await new Promise<void>((resolve) => window.webContents.once('did-finish-load', () => resolve()));
  }
  return window;
}

async function waitForReady(
  timeoutMs: number,
  predicate: (endpoint: { pid?: number }) => boolean = () => true,
): Promise<{ pid?: number; url: string; token: string }> {
  return waitFor(
    () => {
      const snapshot = supervisor?.snapshot();
      if (snapshot?.state !== 'ready' || !snapshot.endpoint) return undefined;
      return predicate(snapshot.endpoint) ? snapshot.endpoint : undefined;
    },
    timeoutMs,
    '宿主未就绪',
  );
}

interface RendererStatus {
  connected: boolean;
  hostPid: number;
  protocolVersion: number;
  pluginCount: number;
}

async function waitForRenderer(
  window: BrowserWindow,
  predicate: (status: RendererStatus) => boolean,
  timeoutMs: number,
): Promise<RendererStatus> {
  return waitFor(
    async () => {
      const status = await readStatus(window);
      return status && predicate(status) ? status : undefined;
    },
    timeoutMs,
    '渲染层未连接宿主',
  );
}

async function readStatus(window: BrowserWindow): Promise<RendererStatus | undefined> {
  if (window.isDestroyed()) return undefined;
  const value = (await window.webContents.executeJavaScript(
    'window.__onceStatus ? JSON.parse(JSON.stringify(window.__onceStatus)) : null',
  )) as RendererStatus | null;
  return value ?? undefined;
}

async function waitFor<T>(
  probe: () => T | undefined | Promise<T | undefined>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value as T;
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
