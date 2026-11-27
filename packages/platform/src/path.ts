import { posix, win32 } from 'node:path';

type Platform = NodeJS.Platform;

/**
 * 按目标平台选择路径实现。
 *
 * 用 `win32` / `posix` 而不是全局 `path`，是为了让 Windows 语义可以在 macOS/Linux 上被测试：
 * 平台差异（盘符、反斜杠、大小写不敏感）只存在于路径处理中，
 * 只要用对实现，就不必真的跑到 Windows 上才能验证分支逻辑。
 */
function pathApi(platform: Platform): typeof posix {
  return platform === 'win32' ? win32 : posix;
}

/**
 * 判断 target 是否位于 root 之内（含 root 自身）。
 *
 * Windows 路径大小写不敏感，必须归一化后比较，否则 `C:\Repo` 与 `c:\repo\x`
 * 会被误判为越界，导致工具在 Windows 上随机失败。
 */
export function isInside(root: string, target: string, platform: Platform = process.platform): boolean {
  const api = pathApi(platform);
  const normalizedRoot = normalizeForCompare(api.resolve(root), platform);
  const normalizedTarget = normalizeForCompare(api.resolve(target), platform);

  if (normalizedRoot === normalizedTarget) return true;

  const rel = api.relative(normalizedRoot, normalizedTarget);
  return rel.length > 0 && !rel.startsWith('..') && !api.isAbsolute(rel);
}

function normalizeForCompare(value: string, platform: Platform): string {
  const normalized = platform === 'win32' ? value.toLowerCase() : value;
  return normalized.replace(/[\\/]+$/, '');
}

/** 对外展示统一使用正斜杠，保证事件日志在不同平台可读且可比对。 */
export function toPosixPath(value: string, platform: Platform = process.platform): string {
  return platform === 'win32' ? value.split('\\').join('/') : value.split('/').join('/');
}

export interface ResolveOptions {
  cwd: string;
  /** 若为 true，则拒绝解析到 cwd 之外的路径。 */
  restrictToCwd?: boolean;
  platform?: Platform;
}

/**
 * 把模型给出的相对路径解析为绝对路径。
 *
 * 模型常常返回相对于仓库根的路径，而不是相对于当前工作目录；
 * 越界检查在工具层执行，这里只负责解析。
 */
export function resolveToolPath(input: string, options: ResolveOptions): string {
  const platform = options.platform ?? process.platform;
  const api = pathApi(platform);
  const absolute = api.isAbsolute(input) ? input : api.resolve(options.cwd, input);

  if (options.restrictToCwd === true && !isInside(options.cwd, absolute, platform)) {
    throw new Error(`路径越界：${input}（平台 ${platform}）不在工作目录 ${options.cwd} 之内`);
  }
  return absolute;
}
