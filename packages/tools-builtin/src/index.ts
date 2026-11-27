import type { Tool } from '@once-harness/core';
import { bashTool } from './bash';
import { editFileTool } from './edit';
import { globTool } from './glob';
import { grepTool } from './grep';
import { readFileTool } from './read';
import { writeFileTool } from './write';

export * from './bash';
export * from './edit';
export * from './glob';
export * from './grep';
export * from './read';
export * from './write';
export * from './fs-utils';

/** 内置工具集合。新增内置工具只需在此追加，无需改动内核。 */
export const builtinTools: readonly Tool[] = [
  readFileTool,
  writeFileTool,
  editFileTool,
  globTool,
  grepTool,
  bashTool,
];
