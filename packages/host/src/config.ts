/** M0 宿主配置：内存构造 + 默认值。文件/环境变量分层在 M1-10 实现。 */

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Limits } from '@once/kernel';

export interface HostConfigInput {
  model: string;
  cwd?: string;
  dataDir?: string;
  defaultProviderId?: string;
  limits?: Partial<Limits>;
  pluginsConfig?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export interface HostConfig {
  model: string;
  cwd: string;
  dataDir: string;
  defaultProviderId?: string;
  limits?: Partial<Limits>;
  pluginsConfig: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export function resolveHostConfig(input: HostConfigInput): HostConfig {
  const cwd = resolve(input.cwd ?? process.cwd());
  return {
    model: input.model,
    cwd,
    dataDir: resolve(input.dataDir ?? join(homedir(), '.once')),
    ...(input.defaultProviderId ? { defaultProviderId: input.defaultProviderId } : {}),
    ...(input.limits ? { limits: input.limits } : {}),
    pluginsConfig: input.pluginsConfig ?? {},
  };
}
