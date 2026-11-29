import test from 'node:test';
import assert from 'node:assert/strict';
import { EntryRendererRegistry } from '@once/plugin-ui-default';
import type { UiRenderContext, UiTimelineEntry } from '@once/ui-sdk';

const userEntry: UiTimelineEntry = { kind: 'user', key: 'm-0', text: 'hello' };
const ctx: UiRenderContext = { openDetails: new Set() };

test('渲染器注册表：高优先级先试，失败或返回空则回退', () => {
  const registry = new EntryRendererRegistry();
  const node = {} as HTMLElement;
  const calls: string[] = [];

  const offLow = registry.register('user', () => {
    calls.push('low');
    return node;
  }, 0);
  registry.register(
    'user',
    () => {
      calls.push('high');
      throw new Error('boom');
    },
    10,
  );

  assert.equal(registry.render(userEntry, ctx), node);
  assert.deepEqual(calls, ['high', 'low']);

  offLow();
  assert.equal(registry.render(userEntry, ctx), undefined);
  assert.equal(
    registry.render({ kind: 'assistant', key: 'm-1', text: '', reasoning: '', streaming: false }, ctx),
    undefined,
  );
});

test('渲染器注册表：注销后不再参与渲染', () => {
  const registry = new EntryRendererRegistry();
  const node = {} as HTMLElement;
  const off = registry.register('user', () => node, 5);
  assert.equal(registry.render(userEntry, ctx), node);
  off();
  assert.equal(registry.render(userEntry, ctx), undefined);
});
