/** 默认 workbench 的渲染器注册表；契约见 @once/ui-sdk 的 UiRendererRegistry。 */

import type {
  UiEntryRenderer,
  UiRenderContext,
  UiRendererRegistry,
  UiTimelineEntry,
} from '@once/ui-sdk';

interface RegisteredRenderer {
  priority: number;
  order: number;
  render: UiEntryRenderer;
}

export class EntryRendererRegistry implements UiRendererRegistry {
  private readonly byKind = new Map<string, RegisteredRenderer[]>();
  private order = 0;

  register(kind: string, render: UiEntryRenderer, priority = 0): () => void {
    const entry: RegisteredRenderer = { priority, order: this.order++, render };
    const list = this.byKind.get(kind) ?? [];
    list.push(entry);
    list.sort((a, b) => b.priority - a.priority || a.order - b.order);
    this.byKind.set(kind, list);
    return () => {
      const current = this.byKind.get(kind);
      if (!current) return;
      const next = current.filter((item) => item !== entry);
      if (next.length === 0) this.byKind.delete(kind);
      else this.byKind.set(kind, next);
    };
  }

  render(entry: UiTimelineEntry, ctx: UiRenderContext): HTMLElement | undefined {
    const list = this.byKind.get(entry.kind);
    if (!list) return undefined;
    for (const item of list) {
      try {
        const node = item.render(entry, ctx);
        if (node) return node;
      } catch {
        // 一个渲染器失败不影响其它渲染器与默认回退。
      }
    }
    return undefined;
  }
}
