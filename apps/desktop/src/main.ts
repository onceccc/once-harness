/**
 * Electron main：窗口、宿主监管与崩溃恢复。
 * main 不承载业务协议；渲染层直接连宿主 WebSocket，只通过 preload 取启动信息。
 */

import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { PROTOCOL_VERSION } from '@once/protocol';
import { installAppProtocol, registerAppScheme } from './launcher/app-protocol.js';
import { builtinUiPlugins } from './launcher/builtin-ui-plugins.js';
import { createElectronHostChildFactory } from './electron-child.js';
import {
  defaultConfigPath,
  configureProvider,
  parseProviderSetupInput,
} from './provider-setup.js';
import {
  loadPluginCatalog,
  readPluginSettings,
  savePluginSettings,
} from './settings/plugin-settings.js';
import { guardWebContents } from './security.js';
import { HostSupervisor, type HostSupervisorSnapshot } from './supervisor.js';
import { createMainWindow } from './window.js';

registerAppScheme();

const SMOKE = process.env['ONCE_DESKTOP_SMOKE'] === '1' || process.argv.includes('--smoke');
const DATA_DIR = process.env['ONCE_DESKTOP_DATA_DIR'] ?? join(homedir(), '.once');
/** 插件设置写用户配置；冒烟固定在临时目录，避免污染开发机。 */
const CONFIG_PATH = SMOKE ? join(DATA_DIR, 'config.json') : defaultConfigPath();

if (SMOKE) {
  app.disableHardwareAcceleration();
  // 冒烟使用临时数据目录，隔离 localStorage 里的模型选择与真实用户设置。
  const smokeUserData = join(DATA_DIR, 'electron-user-data');
  mkdirSync(smokeUserData, { recursive: true });
  app.setPath('userData', smokeUserData);
}

const logger = {
  info: (message: string, detail?: unknown) => console.log(`[once:desktop] ${message}`, detail ?? ''),
  warn: (message: string, detail?: unknown) => console.warn(`[once:desktop] ${message}`, detail ?? ''),
  error: (message: string, detail?: unknown) => console.error(`[once:desktop] ${message}`, detail ?? ''),
};

let mainWindow: BrowserWindow | undefined;
let supervisor: HostSupervisor | undefined;
let restarting: Promise<void> | undefined;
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
  ipcMain.handle('once:provider-setup', async (event, input) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error('拒绝来自非主窗口的配置请求');
    }
    const parsed = parseProviderSetupInput(input);
    const result = await configureProvider(parsed);
    void restartHost();
    return result;
  });
  ipcMain.handle('once:plugin-settings', async (event, id) => {
    ensureMainSender(event);
    if (typeof id !== 'string' || id === '') throw new Error('插件 id 必须是字符串');
    const catalog = await loadPluginCatalog(app.getAppPath());
    return { values: await readPluginSettings(CONFIG_PATH, catalog, id) };
  });
  ipcMain.handle('once:plugin-save-settings', async (event, id, values) => {
    ensureMainSender(event);
    if (typeof id !== 'string' || id === '') throw new Error('插件 id 必须是字符串');
    const catalog = await loadPluginCatalog(app.getAppPath());
    try {
      const saved = await savePluginSettings(CONFIG_PATH, catalog, id, values);
      void restartHost();
      return { values: saved };
    } catch (err) {
      throw new Error(`保存插件配置失败：${errorMessage(err)}`);
    }
  });
  installAppProtocol(app.getAppPath(), builtinUiPlugins(app.getAppPath()));
  openWindow();
  startHost();

  if (SMOKE) void runSmoke();
}

function openWindow(): BrowserWindow {
  const window = createMainWindow(app.getAppPath(), !SMOKE);
  if (SMOKE) {
    window.webContents.on('console-message', (details) => {
      logger.info(`[renderer] ${details.message}`);
    });
  }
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
  const appPath = app.getAppPath();
  // 打包后 app.getAppPath() 是 app.asar 文件；utilityProcess 的 cwd 与入口必须指向
  // 真实目录（asar 已被 asarUnpack 展开到 app.asar.unpacked）。
  const hostRoot = appPath.endsWith('.asar') ? `${appPath}.unpacked` : appPath;
  const created = new HostSupervisor({
    entry: join(hostRoot, 'runtime', 'host-entry.cjs'),
    fork: createElectronHostChildFactory(logger),
    env: {
      ...process.env,
      ONCE_DESKTOP_DATA_DIR: DATA_DIR,
      ONCE_DESKTOP_CWD: process.cwd(),
    },
    cwd: hostRoot,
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

/** 配置写盘后重启宿主，让新的插件配置与模型生效；渲染层会自动重连。 */
function restartHost(): Promise<void> {
  restarting ??= (async () => {
    await stopHost();
    startHost();
  })().finally(() => {
    restarting = undefined;
  });
  return restarting;
}

/** 只接受主窗口发起的特权 IPC；preload 之外的页面拿不到这些通道。 */
function ensureMainSender(event: { sender: unknown }): void {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('拒绝来自非主窗口的配置请求');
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
    logger.info('smoke: 等待宿主就绪');
    const first = await waitForReady(30_000);
    logger.info('smoke: 等待渲染层连接');
    await waitForRenderer(window, (status) => status.connected === true, 20_000);

    const picker = await evaluate<{ options: number; value: string }>(
      window,
      `(() => {
        const select = document.getElementById('model-select');
        return {
          options: select instanceof HTMLSelectElement ? select.querySelectorAll('option').length : 0,
          value: select instanceof HTMLSelectElement ? select.value : '',
        };
      })()`,
    );
    if (picker.options === 0 || picker.value === '') {
      throw new Error(`模型下拉框未初始化：${JSON.stringify(picker)}`);
    }

    const isolation = await evaluate<{
      requireType: string;
      moduleType: string;
      protocol: string;
      bridge: string[];
    }>(
      window,
      `({
        requireType: typeof require,
        moduleType: typeof module,
        protocol: location.protocol,
        bridge: Object.keys(window.once ?? {}).sort(),
      })`,
    );
    if (isolation.requireType !== 'undefined' || isolation.moduleType !== 'undefined') {
      throw new Error(`渲染层仍可访问 Node：${JSON.stringify(isolation)}`);
    }
    if (isolation.protocol !== 'app:') {
      throw new Error(`渲染层未从 app://once 加载：${isolation.protocol}`);
    }
    if (
      isolation.bridge.join(',') !==
      'bootstrap,configureProvider,onHostState,pluginSettings,savePluginSettings'
    ) {
      throw new Error(`preload 暴露了意外的 API：${isolation.bridge.join(',')}`);
    }

    // 插件 tab → 选中插件 → 主区域渲染 README → 返回对话。
    logger.info('smoke: 打开插件说明');
    await evaluate(window, `document.getElementById('tab-plugins').click(); true`);
    await evaluate(window, `document.querySelector('#plugin-list [data-plugin-id]').click(); true`);
    await waitForRenderer(
      window,
      (status) => status.pluginDocOpen && status.pluginDocLoaded && status.pluginDocId !== '',
      10_000,
    );
    const docs = await evaluate<{ tab: string; text: string }>(
      window,
      `({
        tab: document.getElementById('tab-plugins').getAttribute('aria-selected'),
        text: document.getElementById('docs-body').textContent,
      })`,
    );
    if (docs.tab !== 'true' || !docs.text.includes('用途')) {
      throw new Error(`插件说明未正确渲染：tab=${docs.tab} text=${docs.text.slice(0, 120)}`);
    }

    // 插件设置：声明了 harness.config 的插件应显示齿轮，打开后渲染表单（不保存，避免重启宿主）。
    logger.info('smoke: 打开插件设置');
    const gear = await evaluate<boolean>(
      window,
      `(() => {
        const button = document.querySelector('#plugin-list [data-plugin-settings]');
        if (!(button instanceof HTMLElement)) return false;
        button.click();
        return true;
      })()`,
    );
    if (!gear) throw new Error('插件列表没有可配置插件或设置按钮未渲染');
    const settings = await waitFor(
      async () => {
        const value = await evaluate<{ open: boolean; fields: number; title: string }>(
          window,
          `(() => {
            const view = document.getElementById('settings-view');
            return {
              open: view instanceof HTMLElement && !view.hidden,
              fields: document.querySelectorAll('#settings-fields [data-setting-key]').length,
              title: document.getElementById('settings-title')?.textContent ?? '',
            };
          })()`,
        );
        return value.open && value.fields > 0 ? value : undefined;
      },
      10_000,
      '插件设置未渲染',
    );
    if (settings.title === '') throw new Error('插件设置标题为空');
    await evaluate(
      window,
      `document.getElementById('settings-back').click(); document.getElementById('tab-sessions').click(); true`,
    );

    // 新建会话并跑一轮工具调用（mock Provider → echo）。
    logger.info('smoke: 新建会话');
    await evaluate(window, `document.getElementById('new-session').click(); true`);
    const created = await waitForRenderer(window, (status) => status.sessionId !== '', 20_000);
    logger.info('smoke: 提交工具调用');
    await sendMessage(window, 'hello');
    const afterHello = await waitForRenderer(
      window,
      (status) =>
        !status.running &&
        status.messageCount >= 4 &&
        status.toolCards >= 1 &&
        status.assistantText.includes('已完成工具调用'),
      30_000,
    );
    if (afterHello.sessionCount < 1) throw new Error('会话列表没有新会话');

    // 写入工具触发审批；断言 diff 渲染后选择「允许一次」。
    logger.info('smoke: 触发审批');
    await sendMessage(window, 'write: smoke');
    const pending = await waitForRenderer(
      window,
      (status) => status.approvalOpen && status.approvalTool === 'demo_write',
      30_000,
    );
    if (!pending.diffText.includes('+smoke')) {
      throw new Error(`审批未渲染预期 diff：${pending.diffText}`);
    }
    await evaluate(window, `document.getElementById('approve-once').click(); true`);
    await waitForRenderer(
      window,
      (status) =>
        !status.running &&
        !status.approvalOpen &&
        status.messageCount > pending.messageCount,
      30_000,
    );

    // 拒绝审批：模型收到结构化错误后继续，工具卡标记失败。
    logger.info('smoke: 拒绝审批');
    await sendMessage(window, 'write: denied');
    const denyPending = await waitForRenderer(
      window,
      (status) => status.approvalOpen && status.approvalTool === 'demo_write',
      30_000,
    );
    await evaluate(window, `document.getElementById('deny').click(); true`);
    const afterDeny = await waitForRenderer(
      window,
      (status) =>
        !status.running &&
        !status.approvalOpen &&
        status.messageCount > denyPending.messageCount &&
        status.toolStatuses.includes('error') &&
        status.assistantText.includes('已完成工具调用'),
      30_000,
    );
    const firstSessionId = created.sessionId;
    if (afterDeny.sessionId !== firstSessionId) {
      throw new Error(`拒绝后会话发生变化：${afterDeny.sessionId}`);
    }

    // 第二个会话，然后切回第一个会话验证列表与 resume。
    logger.info('smoke: 创建第二个会话并切换');
    await evaluate(window, `document.getElementById('new-session').click(); true`);
    const secondCreated = await waitForRenderer(
      window,
      (status) =>
        status.sessionIds.length >= 2 &&
        status.sessionId !== '' &&
        status.sessionId !== firstSessionId,
      20_000,
    );
    const secondSessionId = secondCreated.sessionId;
    await sendMessage(window, 'hello again');
    await waitForRenderer(
      window,
      (status) =>
        !status.running &&
        status.sessionId === secondSessionId &&
        status.messageCount >= 4,
      30_000,
    );
    await clickSession(window, firstSessionId);
    const firstAgain = await waitForRenderer(
      window,
      (status) =>
        status.sessionId === firstSessionId &&
        status.messageCount >= afterDeny.messageCount,
      20_000,
    );

    if (first.pid === undefined) throw new Error('宿主没有 pid，无法模拟崩溃');
    logger.info('smoke: 杀死宿主并等待重启');
    process.kill(first.pid, 'SIGKILL');
    const second = await waitForReady(30_000, (endpoint) => endpoint.pid !== first.pid);
    const restored = await waitForRenderer(
      window,
      (status) =>
        status.connected &&
        status.hostPid === second.pid &&
        status.sessionId === firstSessionId &&
        status.messageCount >= firstAgain.messageCount,
      30_000,
    );
    logger.info('smoke: 重启后切换到第二个会话');
    await clickSession(window, secondSessionId);
    const secondRestored = await waitForRenderer(
      window,
      (status) =>
        status.sessionId === secondSessionId &&
        status.messageCount >= 4 &&
        status.connected,
      20_000,
    );

    const dom = await evaluate<{
      sessions: number;
      plugins: number;
      messages: number;
      current: boolean;
    }>(
      window,
      `({
        sessions: document.querySelectorAll('#session-list [data-session-id]').length,
        plugins: document.querySelectorAll('#plugin-list .plugin').length,
        messages: document.querySelectorAll('#messages .message, #messages .tool-card').length,
        current: !!document.querySelector('#session-list [data-session-id=${JSON.stringify(secondSessionId)}]'),
      })`,
    );
    if (dom.sessions < 2) throw new Error(`重启后会话列表不完整：${dom.sessions}`);
    if (dom.plugins !== restored.pluginCount) {
      throw new Error(`插件列表数量不一致：${dom.plugins} vs ${restored.pluginCount}`);
    }
    if (dom.messages < 2) throw new Error('重启后消息未从快照恢复');
    if (!dom.current) throw new Error('重启后当前会话不在列表中');

    const snapshot = supervisor?.snapshot();
    if (snapshot?.state !== 'ready' || snapshot.restarts < 1) {
      throw new Error(`重启计数异常：${JSON.stringify(snapshot)}`);
    }
    if (restored.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(`渲染层协议版本异常：${JSON.stringify(restored)}`);
    }
    clearTimeout(timer);
    logger.info(
      `desktop smoke: PASS（会话 ${firstSessionId} / ${secondSessionId}，` +
        `${firstAgain.messageCount} + ${secondRestored.messageCount} 条消息，` +
        `host pid ${first.pid} → ${second.pid}，重启 ${snapshot.restarts} 次，插件 ${restored.pluginCount}）`,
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
  connecting: boolean;
  hostState: string;
  hostPid: number;
  protocolVersion: number;
  pluginCount: number;
  sessionId: string;
  sessionCount: number;
  sessionIds: string[];
  messageCount: number;
  toolCards: number;
  toolStatuses: string[];
  approvalOpen: boolean;
  approvalTool: string;
  running: boolean;
  assistantText: string;
  diffText: string;
  sidebarTab: string;
  pluginDocOpen: boolean;
  pluginDocId: string;
  pluginDocLoaded: boolean;
  lastError: string;
}

async function waitForRenderer(
  window: BrowserWindow,
  predicate: (status: RendererStatus) => boolean,
  timeoutMs: number,
): Promise<RendererStatus> {
  let last: RendererStatus | undefined;
  try {
    return await waitFor(
      async () => {
        const status = await readStatus(window);
        if (status) last = status;
        return status && predicate(status) ? status : undefined;
      },
      timeoutMs,
      '渲染层等待超时',
    );
  } catch (err) {
    throw new Error(`${errorMessage(err)}；最后状态 ${JSON.stringify(last ?? (await readStatus(window)))}`);
  }
}

async function readStatus(window: BrowserWindow): Promise<RendererStatus | undefined> {
  if (window.isDestroyed()) return undefined;
  const value = await evaluate<RendererStatus | null>(
    window,
    'window.__onceStatus ? JSON.parse(JSON.stringify(window.__onceStatus)) : null',
  );
  return value ?? undefined;
}

async function evaluate<T>(window: BrowserWindow, script: string): Promise<T> {
  return (await window.webContents.executeJavaScript(script)) as T;
}

async function clickSession(window: BrowserWindow, sessionId: string): Promise<void> {
  const clicked = await evaluate<boolean>(
    window,
    `(() => {
      const button = document.querySelector('#session-list [data-session-id=${JSON.stringify(sessionId)}]');
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    })()`,
  );
  if (!clicked) throw new Error(`会话不在列表中：${sessionId}`);
}

async function sendMessage(window: BrowserWindow, text: string): Promise<void> {
  await evaluate(
    window,
    `(() => {
      const input = document.getElementById('input');
      input.value = ${JSON.stringify(text)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('composer').requestSubmit();
      return true;
    })()`,
  );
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
