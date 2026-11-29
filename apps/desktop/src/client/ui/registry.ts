/** 桌面内置 UI 插件白名单与加载器。Phase 1 不扫描用户目录。 */

import type { UiWorkbenchModule } from '@once/ui-sdk';

export interface BuiltinUiPlugin {
  id: string;
  entry: string;
}

/**
 * UI 插件的源码与构建产物都在 plugins/*，桌面只保留这个白名单和
 * app://once/ui-plugins 资产入口，不直接 import 具体 UI 实现。
 */
export const BUILTIN_UI_PLUGINS: readonly BuiltinUiPlugin[] = [
  { id: '@once/plugin-ui-default', entry: 'dist/index.js' },
];

export const DEFAULT_WORKBENCH_ID = '@once/plugin-ui-default';

export async function loadBuiltinWorkbench(
  id: string = DEFAULT_WORKBENCH_ID,
): Promise<UiWorkbenchModule> {
  const plugin = BUILTIN_UI_PLUGINS.find((item) => item.id === id);
  if (!plugin) throw new Error(`未知的内置 workbench: ${id}`);
  // 同源 app://once 资产路由；不把 UI 实现编译进桌面 bundle。
  const url = `/ui-plugins/${plugin.id}/${plugin.entry}`;
  return import(url) as Promise<UiWorkbenchModule>;
}
