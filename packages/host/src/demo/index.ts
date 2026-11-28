/** M0 内存发行版：演示 Provider + 工具 + 策略 + 提示词，全部以插件形式装配。 */

import type { Plugin } from '@once/kernel';
import { createMockProviderPlugin } from './mock-provider.js';
import { createDemoPolicyPlugin, type PolicyMode } from './policy.js';
import { createDemoPromptPlugin } from './prompt.js';
import { createDemoToolsPlugin } from './tools.js';

export * from './mock-provider.js';
export * from './policy.js';
export * from './prompt.js';
export * from './tools.js';

export interface MemoryDistributionOptions {
  policyMode?: PolicyMode;
}

export function createMemoryDistribution(options: MemoryDistributionOptions = {}): Plugin[] {
  return [
    createDemoPromptPlugin(),
    createDemoPolicyPlugin({ ...(options.policyMode ? { mode: options.policyMode } : {}) }),
    createMockProviderPlugin(),
    createDemoToolsPlugin(),
  ];
}
