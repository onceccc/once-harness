/** 主窗口：只加载本地文件，渲染层没有任何 Node 能力。 */

import { join } from 'node:path';
import { BrowserWindow } from 'electron';
import { windowWebPreferences } from './security.js';

export function createMainWindow(appPath: string, show: boolean): BrowserWindow {
  const window = new BrowserWindow({
    width: 1080,
    height: 720,
    show,
    title: 'once',
    backgroundColor: '#0f1216',
    webPreferences: windowWebPreferences(join(appPath, 'runtime', 'preload.cjs')),
  });
  window.setMenuBarVisibility(false);
  void window.loadFile(join(appPath, 'renderer', 'index.html'));
  return window;
}
