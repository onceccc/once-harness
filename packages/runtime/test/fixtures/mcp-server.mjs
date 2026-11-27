/**
 * 最小 MCP 服务端 fixture，用于测试 McpClient。
 * 传输：换行分隔的 JSON-RPC 2.0。
 */
process.stdin.setEncoding('utf8');

let buffer = '';

process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let boundary = buffer.indexOf('\n');
  while (boundary !== -1) {
    const line = buffer.slice(0, boundary).trim();
    buffer = buffer.slice(boundary + 1);
    boundary = buffer.indexOf('\n');
    if (line.length === 0) continue;
    handle(JSON.parse(line));
  }
});

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function handle(message) {
  if (message.method === 'initialize') {
    reply(message.id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'fixture', version: '0.0.1' },
    });
    return;
  }

  if (message.method === 'tools/list') {
    reply(message.id, {
      tools: [
        {
          name: 'echo',
          description: '原样回显 text 参数',
          inputSchema: {
            type: 'object',
            properties: { text: { type: 'string', description: '要回显的文本' } },
            required: ['text'],
          },
        },
      ],
    });
    return;
  }

  if (message.method === 'tools/call') {
    const args = message.params?.arguments ?? {};
    reply(message.id, { content: [{ type: 'text', text: `echo: ${args.text ?? ''}` }] });
    return;
  }

  if (typeof message.id === 'number') reply(message.id, {});
}
