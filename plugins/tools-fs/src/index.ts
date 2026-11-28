/** 文件工具插件：read_file / write_file / edit_file / glob / grep。 */

import { definePlugin, type Tool } from '@once/plugin-sdk';
import { createEditTool } from './edit.js';
import { readFsConfig } from './fs-utils.js';
import { createGlobTool } from './glob.js';
import { createGrepTool } from './grep.js';
import { createReadTool } from './read.js';
import { createWriteTool } from './write.js';

export * from './fs-utils.js';
export { createEditTool } from './edit.js';
export { createGlobTool } from './glob.js';
export { createGrepTool } from './grep.js';
export { createReadTool } from './read.js';
export { createWriteTool } from './write.js';

export function createFileTools(raw: Readonly<Record<string, unknown>> = {}): Tool[] {
  const config = readFsConfig(raw);
  return [
    createReadTool(config),
    createWriteTool(config),
    createEditTool(config),
    createGlobTool(config),
    createGrepTool(config),
  ];
}

export default definePlugin({
  id: '@once/plugin-tools-fs',
  setup(ctx) {
    for (const tool of createFileTools(ctx.config)) ctx.registerTool(tool);
  },
});
