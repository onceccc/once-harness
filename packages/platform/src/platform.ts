/** 平台标识：全仓库唯一允许读取 process.platform 的位置。 */

export const PLATFORM_PACKAGE = '@once/platform';

export type SupportedPlatform = 'darwin' | 'win32';
export type AnyPlatform = SupportedPlatform | 'other';

export function currentPlatform(): AnyPlatform {
  if (process.platform === 'darwin') return 'darwin';
  if (process.platform === 'win32') return 'win32';
  return 'other';
}

export function isWindows(): boolean {
  return currentPlatform() === 'win32';
}
