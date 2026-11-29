import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  guardWebContents,
  isAllowedNavigation,
  windowWebPreferences,
  type NavigableContents,
} from '@once/desktop';

test('窗口默认无 Node、启用上下文隔离与沙箱', () => {
  const prefs = windowWebPreferences('/app/runtime/preload.cjs');
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.nodeIntegrationInWorker, false);
  assert.equal(prefs.nodeIntegrationInSubFrames, false);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.webSecurity, true);
  assert.equal(prefs.webviewTag, false);
  assert.equal(prefs.allowRunningInsecureContent, false);
  assert.equal(prefs.backgroundThrottling, false);
  assert.equal(prefs.preload, '/app/runtime/preload.cjs');
});

test('导航守卫：只允许本地页面，拒绝新窗口', () => {
  const contents = new FakeContents();
  guardWebContents(contents);
  assert.deepEqual(contents.windowOpenHandler?.(), { action: 'deny' });

  assert.equal(navigate(contents, 'file:///app/renderer/index.html'), false);
  assert.equal(navigate(contents, 'app://once/index.html'), false);
  assert.equal(navigate(contents, 'https://example.com'), true);
  assert.equal(navigate(contents, 'javascript:alert(1)'), true);

  assert.equal(isAllowedNavigation('file:///tmp/index.html'), true);
  assert.equal(isAllowedNavigation('app://other/index.html'), false);
});

test('渲染页面沿用严格 CSP 且没有 Node 依赖', () => {
  const html = read('../renderer/index.html');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /script-src 'self'/);
  assert.match(html, /connect-src 'self' ws:\/\/127\.0\.0\.1:\*/);
  assert.match(html, /base-uri 'none'/);
  assert.match(html, /src="\/client\/app\.js"/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);

  const script = read('../dist/client/app.js');
  assert.doesNotMatch(script, /\brequire\s*\(/);
  assert.doesNotMatch(script, /from\s+['"]node:/);
  assert.doesNotMatch(script, /from\s+['"]electron['"]/);
  assert.doesNotMatch(script, /\bprocess\s*\./);
  assert.doesNotMatch(script, /\.innerHTML\s*=/);
});

test('启动器只保留 root，默认布局由内置 workbench 模板提供', () => {
  const html = read('../renderer/index.html');
  assert.match(html, /<div id="root"><\/div>/);
  assert.doesNotMatch(html, /id="app"/);

  const template = read('../../../plugins/ui-default/assets/template.html');
  assert.match(template, /<div id="app">/);
  assert.match(template, /id="messages"/);
  assert.doesNotMatch(template, /<script/);
});

test('preload 只暴露启动快照、状态订阅与受校验的 Provider 配置', () => {
  const preload = read('../runtime/preload.cjs');
  assert.match(preload, /contextBridge\.exposeInMainWorld\('once'/);
  assert.match(preload, /bootstrap:/);
  assert.match(preload, /configureProvider:/);
  assert.match(preload, /onHostState:/);
  assert.doesNotMatch(preload, /exposeInMainWorld\([^)]*ipcRenderer/);
  assert.doesNotMatch(preload, /nodeIntegration/);
});

class FakeContents implements NavigableContents {
  windowOpenHandler: (() => { action: 'deny' }) | undefined;
  private navigate: ((event: { preventDefault(): void }, url: string) => void) | undefined;

  setWindowOpenHandler(handler: () => { action: 'deny' }): void {
    this.windowOpenHandler = handler;
  }

  on(
    event: 'will-navigate',
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): void {
    if (event === 'will-navigate') this.navigate = listener;
  }

  emitNavigate(url: string): boolean {
    let prevented = false;
    this.navigate?.({ preventDefault: () => { prevented = true; } }, url);
    return prevented;
  }
}

function navigate(contents: FakeContents, url: string): boolean {
  return contents.emitNavigate(url);
}

function read(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
}
