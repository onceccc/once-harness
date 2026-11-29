/** 启动器内置 UI 插件白名单：Phase 1 固定随发行版分发，不扫描用户目录。 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UiPluginRoot } from './app-protocol.js';

export const BUILTIN_UI_PLUGIN_ID = '@once/plugin-ui-default';

export function builtinUiPlugins(appPath: string): UiPluginRoot[] {
  try {
    // ESM 解析遵循 package exports；CJS require.resolve 没有 require 条件会失败。
    const entry = fileURLToPath(import.meta.resolve(BUILTIN_UI_PLUGIN_ID));
    return [{ id: BUILTIN_UI_PLUGIN_ID, dir: dirname(dirname(entry)) }];
  } catch {
    return [
      {
        id: BUILTIN_UI_PLUGIN_ID,
        dir: join(appPath, 'node_modules', '@once', 'plugin-ui-default'),
      },
    ];
  }
}
