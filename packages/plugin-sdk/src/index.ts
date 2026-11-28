/**
 * 插件作者唯一需要依赖的包。
 * 只包含内核契约 re-export、definePlugin，以及（后续）一致性测试工具。
 */

export * from '@once/kernel';
export * from './testing.js';
export * from './conformance.js';

import type { Plugin } from '@once/kernel';

/** 让插件对象获得类型检查与 IDE 提示。 */
export function definePlugin(plugin: Plugin): Plugin {
  return plugin;
}
