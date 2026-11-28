/** 守护进程 endpoint：~/.once/run/host.json 的读写、权限与陈旧检测。 */

import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface HostEndpoint {
  url: string;
  token: string;
  pid: number;
  startedAt: number;
}

export class EndpointError extends Error {
  readonly code: string = 'endpoint_error';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'EndpointError';
  }
}

export class EndpointInUseError extends EndpointError {
  override readonly code: string = 'endpoint_in_use';

  constructor(
    readonly path: string,
    readonly pid: number,
  ) {
    super(`数据目录已被 pid ${pid} 的宿主占用: ${path}`);
    this.name = 'EndpointInUseError';
  }
}

export function defaultEndpointPath(dataDir: string): string {
  return join(dataDir, 'run', 'host.json');
}

/** 写入 0600 的 endpoint；Windows 上 chmod 语义有限，但仍尝试收紧。 */
export async function writeHostEndpoint(path: string, endpoint: HostEndpoint): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(endpoint, null, 2)}\n`, { mode: 0o600 });
  try {
    await chmod(path, 0o600);
  } catch {
    // Windows 不支持 POSIX mode；不把它当作启动失败。
  }
}

/** 读取并校验 endpoint；文件不存在返回 undefined。 */
export async function readHostEndpoint(path: string): Promise<HostEndpoint | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (isCode(err, 'ENOENT')) return undefined;
    throw new EndpointError(`无法读取 endpoint ${path}: ${errorMessage(err)}`, { cause: err });
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new EndpointError(`endpoint 不是合法 JSON: ${path}`);
  }
  return validateEndpoint(value, path);
}

/** 只删除属于自己的 endpoint，避免误删接管者的文件。 */
export async function removeHostEndpoint(path: string, token?: string): Promise<void> {
  if (token !== undefined) {
    const current = await readHostEndpoint(path).catch(() => undefined);
    if (!current || current.token !== token) return;
  }
  await rm(path, { force: true });
}

/** 启动前检测：同一数据目录已有存活宿主则拒绝启动。 */
export async function assertEndpointAvailable(path: string, token?: string): Promise<void> {
  const current = await readHostEndpoint(path).catch(() => undefined);
  if (!current) return;
  if (current.pid === process.pid) {
    if (token !== undefined && current.token === token) return;
    throw new EndpointInUseError(path, current.pid);
  }
  if (!isProcessAlive(current.pid)) {
    await removeHostEndpoint(path);
    return;
  }
  throw new EndpointInUseError(path, current.pid);
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return isCode(err, 'EPERM');
  }
}

function validateEndpoint(value: unknown, path: string): HostEndpoint {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new EndpointError(`endpoint 必须是对象: ${path}`);
  }
  const record = value as Record<string, unknown>;
  const url = record['url'];
  const token = record['token'];
  const pid = record['pid'];
  const startedAt = record['startedAt'];
  if (typeof url !== 'string' || url.length === 0) {
    throw new EndpointError(`endpoint.url 无效: ${path}`);
  }
  if (typeof token !== 'string' || token.length === 0) {
    throw new EndpointError(`endpoint.token 无效: ${path}`);
  }
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    throw new EndpointError(`endpoint.pid 无效: ${path}`);
  }
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) {
    throw new EndpointError(`endpoint.startedAt 无效: ${path}`);
  }
  return { url, token, pid, startedAt };
}

function isCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
