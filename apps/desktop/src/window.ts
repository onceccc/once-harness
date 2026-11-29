/** 主窗口：只加载本地 app://once 页面，渲染层没有任何 Node 能力。 */

import { join } from 'node:path';
import { BrowserWindow } from 'electron';
import { APP_INDEX_URL } from './launcher/app-protocol.js';
import { windowWebPreferences } from './security.js';

export function createMainWindow(appPath: string, show: boolean): BrowserWindow {
  const window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    show,
    title: 'once',
    backgroundColor: '#0f1216',
    webPreferences: windowWebPreferences(join(appPath, 'runtime', 'preload.cjs')),
  });
  window.setMenuBarVisibility(false);
  void window.loadURL(APP_INDEX_URL);
  return window;
}
