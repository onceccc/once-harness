/**
 * 渲染层安全基线：无 Node、上下文隔离、沙箱、禁止导航与新窗口。
 * 只用类型导入 Electron，便于在纯 Node 测试中校验配置。
 */

import type { WebPreferences } from 'electron';

export interface NavigableContents {
  setWindowOpenHandler(handler: () => { action: 'deny' }): void;
  on(
    event: 'will-navigate',
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): void;
}

/** 只有本地页面可以成为渲染层，业务协议一律走 WebSocket。 */
export function windowWebPreferences(preloadPath: string): WebPreferences {
  return {
    preload: preloadPath,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    spellcheck: false,
    // 最小化/隐藏窗口时仍继续接收流式事件，避免后台节流让 UI 状态落后。
    backgroundThrottling: false,
  };
}

export function guardWebContents(contents: NavigableContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url)) event.preventDefault();
  });
}

export function isAllowedNavigation(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'file:') return true;
  return parsed.protocol === 'app:' && parsed.hostname === 'once';
}
