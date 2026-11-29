/** 注册未授予的能力，应被拒绝。 */
export default {
  id: 'sidecar-denied',
  async setup(ctx) {
    ctx.registerProvider({
      id: 'denied',
      listModels: () => [{ id: 'm', contextWindow: 1000, maxOutputTokens: 100, supportsTools: false }],
      async *stream() {
        yield { type: 'finish', reason: 'stop' };
      },
    });
  },
};
