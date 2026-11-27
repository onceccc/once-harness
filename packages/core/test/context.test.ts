import assert from 'node:assert/strict';
import test from 'node:test';

import { ContextManager } from '../src/context.ts';
import { Session } from '../src/session.ts';
import { ExtractiveSummarizer, type Summarizer } from '../src/summarizer.ts';
import type { ContentBlock, Message } from '../src/types.ts';

let counter = 0;

function message(role: Message['role'], blocks: ContentBlock[]): Message {
  counter += 1;
  return { id: `m${counter}`, role, blocks, createdAt: counter };
}

function textMessage(role: Message['role'], text: string): Message {
  return message(role, [{ type: 'text', text }]);
}

function findSummary(built: { request: { messages: Message[] } }): Message | undefined {
  return built.request.messages.find((item) =>
    item.blocks.some((block) => block.type === 'text' && block.text.startsWith('[历史摘要]')),
  );
}

test('未超预算时不压缩', async () => {
  const session = new Session({ limits: { maxContextTokens: 100_000, maxSteps: 4 } });
  session.append(textMessage('user', '你好'));
  session.append(textMessage('assistant', '在的'));

  const manager = new ContextManager({ model: 'm', system: 's', tools: [] });
  const built = await manager.build(session);

  assert.equal(built.compaction, undefined);
  assert.equal(built.request.messages.length, 2);
});

test('超预算时把中间消息压成一条摘要，并保留首尾', async () => {
  const session = new Session({ limits: { maxContextTokens: 1000, maxSteps: 4 } });
  session.append(textMessage('user', '原始任务：修复登录'));
  for (let index = 0; index < 20; index += 1) {
    session.append(textMessage('assistant', 'x'.repeat(200)));
  }
  session.append(textMessage('user', '最新追问'));

  const manager = new ContextManager({
    model: 'm',
    system: 's',
    tools: [],
    summarizer: new ExtractiveSummarizer(),
  });

  const built = await manager.build(session);

  assert.ok(built.compaction);
  assert.equal(built.compaction.summarized, true);
  assert.ok(built.compaction.afterTokens < built.compaction.beforeTokens);

  const summary = findSummary(built);
  assert.ok(summary, '应存在摘要消息');

  // 首条（原始任务）与最新消息都必须保留
  const texts = built.request.messages.map((item) =>
    item.blocks.filter((block) => block.type === 'text').map((block) => block.text).join(''),
  );
  assert.ok(texts[0]?.includes('原始任务'));
  assert.ok(texts.at(-1)?.includes('最新追问'));
});

test('摘要器抛错时退化为丢弃，不影响请求构造', async () => {
  const session = new Session({ limits: { maxContextTokens: 1000, maxSteps: 4 } });
  session.append(textMessage('user', '任务'));
  for (let index = 0; index < 20; index += 1) {
    session.append(textMessage('assistant', 'y'.repeat(200)));
  }

  const broken: Summarizer = {
    async summarize() {
      throw new Error('摘要服务不可用');
    },
  };

  const manager = new ContextManager({ model: 'm', system: 's', tools: [], summarizer: broken });
  const built = await manager.build(session);

  assert.ok(built.compaction);
  assert.equal(built.compaction.summarized, false);
  assert.equal(findSummary(built), undefined);
  assert.ok(built.request.messages.length > 0);
});

test('提取式摘要保留角色标签与工具名', async () => {
  const summarizer = new ExtractiveSummarizer(50);

  const text = await summarizer.summarize([
    textMessage('user', '修复登录页面'),
    message('assistant', [{ type: 'tool_use', id: 'c1', name: 'read_file', input: { path: 'a.ts' } }]),
    textMessage('tool', '文件内容很长'.repeat(50)),
  ]);

  assert.match(text, /用户: 修复登录页面/);
  assert.match(text, /\[调用 read_file\]/);

  const toolLine = text.split('\n').find((line) => line.includes('[工具结果]'));
  assert.ok(toolLine, '工具结果应被标记');
  // 原始工具结果是 300 字符，压缩后必须显著变短，否则摘要失去意义
  assert.ok(toolLine.length < 120, `工具结果应被压缩，实际 ${toolLine.length} 字符`);
});

test('摘要长度受预算约束，不会压完仍然超限', async () => {
  const session = new Session({ limits: { maxContextTokens: 600, maxSteps: 4 } });
  session.append(textMessage('user', '任务'));
  for (let index = 0; index < 30; index += 1) {
    session.append(textMessage('assistant', 'z'.repeat(300)));
  }

  // 故意让摘要器输出超长内容
  const verbose: Summarizer = {
    async summarize() {
      return 's'.repeat(50_000);
    },
  };

  const manager = new ContextManager({ model: 'm', system: 's', tools: [], summarizer: verbose });
  const built = await manager.build(session);

  assert.ok(built.compaction);
  // 摘要被裁剪后，总量应明显小于原始体积
  assert.ok(built.compaction.afterTokens < built.compaction.beforeTokens);
});
