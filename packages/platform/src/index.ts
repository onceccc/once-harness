/**
 * 平台差异收敛层。
 *
 * M1-01 将在这里实现 detectShell / killTree / 路径 / EOL / 编码。
 * 在 M0 阶段仅作为包骨架存在，确保包边界与依赖方向先立起来。
 */

export const PLATFORM_PACKAGE = '@once/platform';

export type SupportedPlatform = 'darwin' | 'win32';

/** 唯一允许读取 process.platform 的位置。 */
export function currentPlatform(): SupportedPlatform | 'other' {
  if (process.platform === 'darwin') return 'darwin';
  if (process.platform === 'win32') return 'win32';
  return 'other';
}

export function isWindows(): boolean {
  return currentPlatform() === 'win32';
}
