/**
 * 可拖动分栏：尺寸约束、localStorage 持久化与指针/键盘绑定。
 * 渲染层专用，不接触 Node 或 Electron。
 */

export const SIDEBAR_DEFAULT = 288;
export const SIDEBAR_MIN = 220;
export const MAIN_MIN = 420;
export const SPLITTER_SIZE = 6;
export const SESSIONS_MIN = 120;
export const PLUGINS_MIN = 120;
export const KEY_STEP = 16;

export type SplitterAxis = 'x' | 'y';

export interface SplitterOptions {
  axis: SplitterAxis;
  /** 读取当前尺寸（像素）。 */
  current: () => number;
  /** 应用新尺寸；实现方负责夹取到合法范围。 */
  apply: (size: number) => void;
  /** 拖动结束或键盘调整后触发，用于持久化。 */
  onChange?: () => void;
}

/** 侧栏宽度：保留主区最小宽度，窗口过窄时至少给到 SIDEBAR_MIN。 */
export function clampSidebar(width: number, viewportWidth: number): number {
  const max = Math.max(SIDEBAR_MIN, viewportWidth - MAIN_MIN - SPLITTER_SIZE);
  return Math.round(Math.min(Math.max(width, SIDEBAR_MIN), max));
}

/** 会话面板高度：插件面板至少保留 PLUGINS_MIN。 */
export function clampSessions(height: number, available: number): number {
  const max = Math.max(SESSIONS_MIN, available - PLUGINS_MIN);
  return Math.round(Math.min(Math.max(height, SESSIONS_MIN), max));
}

/** 解析 localStorage 中的尺寸；非法值按未设置处理。 */
export function parseSize(value: string | null): number | undefined {
  const size = value === null ? Number.NaN : Number(value);
  return Number.isFinite(size) && size > 0 ? size : undefined;
}

export function readSize(key: string): number | undefined {
  try {
    return parseSize(localStorage.getItem(key));
  } catch {
    return undefined;
  }
}

export function writeSize(key: string, size: number | undefined): void {
  try {
    if (size === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, String(size));
  } catch {
    // 存储不可用（隐私模式等）时只在本次会话生效。
  }
}

/** 指针拖动 + 方向键调整；方向键步长 16px，Shift 三倍。 */
export function bindSplitter(handle: HTMLElement, options: SplitterOptions): void {
  let move: ((event: PointerEvent) => void) | undefined;
  const stop = (event: PointerEvent): void => {
    if (!move) return;
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', stop);
    handle.removeEventListener('pointercancel', stop);
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    document.body.classList.remove(`resizing-${options.axis}`);
    handle.classList.remove('active');
    move = undefined;
    options.onChange?.();
  };
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || move) return;
    const origin = options.axis === 'x' ? event.clientX : event.clientY;
    const start = options.current();
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add(`resizing-${options.axis}`);
    handle.classList.add('active');
    move = (next) => {
      const position = options.axis === 'x' ? next.clientX : next.clientY;
      options.apply(start + position - origin);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
    event.preventDefault();
  });
  handle.addEventListener('keydown', (event) => {
    const back = options.axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
    const forward = options.axis === 'x' ? 'ArrowRight' : 'ArrowDown';
    if (event.key !== back && event.key !== forward) return;
    event.preventDefault();
    const delta = (event.key === forward ? 1 : -1) * (event.shiftKey ? KEY_STEP * 3 : KEY_STEP);
    options.apply(options.current() + delta);
    options.onChange?.();
  });
}
