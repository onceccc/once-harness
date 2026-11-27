/**
 * Electron 主进程：只做三件事——拉起后端、开窗口、关窗口时清理。
 *
 * 刻意保持极薄：所有业务逻辑都在 server.ts 里，界面在 renderer/ 里。
 * 这样即便 Electron 二进制不可用，也能直接用浏览器访问同一套界面验证功能，
 * 不会因为一个原生依赖卡死整块工作。
 *
 * 用 .cjs 而非 .ts：Electron 主进程直接运行 TypeScript 需要构建链，
 * M3 阶段不引入，避免为一个薄壳增加编译步骤。
 */
const { app, BrowserWindow, shell } = require('electron');
const { spawn } = require('node:child_process');
const { resolve } = require('node:path');

const PORT = Number(process.env.ONCE_HARNESS_PORT || 4317);
const BASE_URL = `http://127.0.0.1:${PORT}`;

let backend = null;

function startBackend() {
  const here = resolve(__dirname);
  const repoRoot = resolve(here, '../../..');
  const tsxBin = resolve(repoRoot, 'node_modules/.bin/tsx');

  backend = spawn(tsxBin, [resolve(here, 'server.ts'), '--port', String(PORT)], {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: process.env,
  });

  backend.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(`[electron] 后端进程退出，code=${code}`);
    }
  });
}

async function waitForBackend(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE_URL}/api/state`);
      if (response.ok) return;
    } catch {
      // 还未就绪，继续等待
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`后端启动超时（${timeoutMs}ms），请检查 ${BASE_URL}`);
}

async function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    backgroundColor: '#1e1e1e',
    title: 'once-harness',
    webPreferences: {
      // 渲染进程不得持有 Node 能力：界面只通过 HTTP 与后端对话，
      // 这样即使渲染层被注入恶意内容，也拿不到文件系统。
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // 外部链接交给系统浏览器，避免在应用内打开任意页面。
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  await win.loadURL(BASE_URL);
}

app.whenReady().then(async () => {
  try {
    startBackend();
    await waitForBackend();
    await createWindow();
  } catch (error) {
    console.error('[electron] 启动失败：', error);
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (backend && !backend.killed) backend.kill();
});
