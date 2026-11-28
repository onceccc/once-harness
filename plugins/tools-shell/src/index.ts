/** Shell 工具插件。 */

import { definePlugin, type Tool } from '@once/plugin-sdk';
import { createShellTool, readShellConfig } from './shell.js';

export * from './shell.js';

export function createShellTools(raw: Readonly<Record<string, unknown>> = {}): Tool[] {
  return [createShellTool(readShellConfig(raw))];
}

export default definePlugin({
  id: '@once/plugin-tools-shell',
  setup(ctx) {
    for (const tool of createShellTools(ctx.config)) ctx.registerTool(tool);
  },
});
