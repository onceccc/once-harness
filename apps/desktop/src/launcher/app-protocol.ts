/**
 * 渲染层使用 app://once 本地协议：给页面稳定 Origin，ES 模块可用，
 * 同时避免为 file:// 打开额外的文件访问开关。只服务 renderer 与 dist/client。
 */

import { readFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { protocol } from 'electron';

export const APP_SCHEME = 'app';
export const APP_HOST = 'once';
export const APP_ORIGIN = 'app://once';
export const APP_INDEX_URL = `${APP_ORIGIN}/index.html`;

const CLIENT_PREFIX = '/client/';
const UI_PLUGIN_PREFIX = '/ui-plugins/';

export interface UiPluginRoot {
  id: string;
  dir: string;
}

export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
}

export function installAppProtocol(
  appPath: string,
  uiPlugins: readonly UiPluginRoot[] = [],
): void {
  const rendererRoot = join(appPath, 'renderer');
  const clientRoot = join(appPath, 'dist', 'client');
  const docsFile = join(appPath, 'plugin-docs', 'plugin-docs.json');

  protocol.handle(APP_SCHEME, async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return notFound();
    }
    if (url.hostname !== APP_HOST) return notFound();

    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return notFound();
    }

    if (pathname === '/plugin-docs.json') {
      try {
        return new Response(await readFile(docsFile), {
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      } catch {
        return notFound();
      }
    }

    const uiAsset = resolveUiPluginAsset(pathname, uiPlugins);
    if (uiAsset) {
      const file = resolve(uiAsset.dir, uiAsset.relativePath);
      if (!isInside(uiAsset.dir, file)) return forbidden();
      try {
        const data = await readFile(file);
        return new Response(data, {
          headers: { 'content-type': contentType(file) },
        });
      } catch {
        return notFound();
      }
    }

    const clientAsset = pathname === '/client' || pathname.startsWith(CLIENT_PREFIX);
    const root = clientAsset ? clientRoot : rendererRoot;
    const relativePath =
      pathname === '/' || pathname === ''
        ? 'index.html'
        : clientAsset
          ? pathname.slice(CLIENT_PREFIX.length)
          : pathname.replace(/^\/+/, '');
    if (relativePath === '') return notFound();

    const file = resolve(root, relativePath);
    if (!isInside(root, file)) return forbidden();

    try {
      const data = await readFile(file);
      return new Response(data, {
        headers: { 'content-type': contentType(file) },
      });
    } catch {
      return notFound();
    }
  });
}

function resolveUiPluginAsset(
  pathname: string,
  plugins: readonly UiPluginRoot[],
): { dir: string; relativePath: string } | undefined {
  if (!pathname.startsWith(UI_PLUGIN_PREFIX)) return undefined;
  for (const plugin of plugins) {
    const prefix = `${UI_PLUGIN_PREFIX}${plugin.id}/`;
    if (!pathname.startsWith(prefix)) continue;
    const relativePath = pathname.slice(prefix.length);
    if (relativePath === '') return undefined;
    return { dir: plugin.dir, relativePath };
  }
  return undefined;
}

function isInside(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function contentType(file: string): string {
  switch (extname(file).toLowerCase()) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.ico':
      return 'image/x-icon';
    default:
      return 'application/octet-stream';
  }
}

function notFound(): Response {
  return new Response('not found', { status: 404 });
}

function forbidden(): Response {
  return new Response('forbidden', { status: 403 });
}
