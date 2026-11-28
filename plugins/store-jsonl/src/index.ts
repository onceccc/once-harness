/** JSONL 会话存储插件。 */

import { definePlugin } from '@once/plugin-sdk';
import { JsonlSessionStore, type JsonlStoreOptions } from './store.js';

export * from './store.js';

export function createJsonlStore(options: JsonlStoreOptions): JsonlSessionStore {
  return new JsonlSessionStore(options);
}

export default definePlugin({
  id: '@once/plugin-store-jsonl',
  setup(ctx) {
    const configured = ctx.config['root'];
    const root = typeof configured === 'string' && configured.length > 0 ? configured : ctx.dataDir;
    const store = new JsonlSessionStore({ root, logger: ctx.logger });
    ctx.registerStore(store);
    ctx.onDispose(() => store.close());
  },
});
