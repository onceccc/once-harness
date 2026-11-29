/** Sidecar 测试插件：覆盖工具、Provider、命令、钩子与事件。 */
export default {
  id: 'sidecar-demo',
  async setup(ctx) {
    let received = 0;
    ctx.subscribe(() => {
      received += 1;
    });

    ctx.registerTool({
      name: 'sidecar_echo',
      description: '在子进程里回显',
      inputSchema: {
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value'],
        additionalProperties: false,
      },
      annotations: { readOnly: true, risk: 'low' },
      async execute(input) {
        if (input.value === 'die') process.exit(7);
        ctx.emit('plugin:sidecar:ping', { value: input.value }, { sessionId: 's1' });
        return { content: `sidecar:${input.value}` };
      },
      async preview(input) {
        return { title: `侧车 ${input.value}` };
      },
    });

    ctx.registerTool({
      name: 'sidecar_events',
      description: '返回已收到的事件数',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnly: true, risk: 'low' },
      async execute() {
        return { content: String(received) };
      },
    });

    ctx.registerProvider({
      id: 'sidecar-provider',
      listModels: () => [
        { id: 'model', contextWindow: 1000, maxOutputTokens: 100, supportsTools: true },
      ],
      async *stream(request) {
        yield { type: 'text', index: 0, delta: `sidecar:${request.messages.length}` };
        yield { type: 'finish', reason: 'stop' };
      },
    });

    ctx.registerCommand({
      name: 'sidecar_cmd',
      description: '侧车命令',
      async run(commandCtx) {
        return { content: `cmd:${commandCtx.args}` };
      },
    });

    ctx.on(
      'tool.before',
      ({ call }) => {
        if (call.name === 'blocked') return { action: 'deny', reason: 'blocked by sidecar' };
      },
      { priority: 5 },
    );

    ctx.onDispose(() => {
      ctx.emit('plugin:sidecar:disposed', {});
    });
  },
};
