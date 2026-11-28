import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus, silentLogger, type EventInit, type HarnessEvent } from '@once/kernel';

function started(sessionId: string, turnId: string): EventInit {
  return {
    type: 'turn.started',
    sessionId,
    turnId,
    durable: true,
    input: { text: 'hi' },
  };
}

test('每个会话独立 seq，宿主级事件使用独立计数', () => {
  const bus = new EventBus({ now: () => 100 });
  const a1 = bus.emit(started('a', 't1'));
  const a2 = bus.emit(started('a', 't2'));
  const b1 = bus.emit(started('b', 't3'));
  const host = bus.emit({
    type: 'plugin:demo:event',
    sessionId: '',
    durable: false,
    data: { ok: true },
  });

  assert.deepEqual([a1.seq, a2.seq, b1.seq], [1, 2, 1]);
  assert.equal(host.seq, 1);
  assert.equal(bus.lastSeq('a'), 2);
  assert.equal(bus.lastSeq('b'), 1);
});

test('订阅者在插件暂存期不收到事件，commit 后收到，revoke 后停止', () => {
  const bus = new EventBus();
  const received: HarnessEvent[] = [];
  bus.beginStaging('p1');
  const off = bus.subscribe('p1', (event) => received.push(event));

  bus.emit(started('a', 't1'));
  assert.equal(received.length, 0);

  bus.commit('p1');
  bus.emit(started('a', 't2'));
  assert.equal(received.length, 1);

  bus.suspendOwner('p1', true);
  bus.emit(started('a', 't3'));
  assert.equal(received.length, 1);

  bus.suspendOwner('p1', false);
  bus.emit(started('a', 't4'));
  assert.equal(received.length, 2);

  off();
  bus.emit(started('a', 't5'));
  assert.equal(received.length, 2);
});

test('订阅者异常不影响其他订阅者，也不阻断 emit', () => {
  const bus = new EventBus({ log: silentLogger });
  const seen: number[] = [];
  bus.subscribe('bad', () => {
    throw new Error('boom');
  });
  bus.subscribe('good', (event) => seen.push(event.seq));

  const event = bus.emit(started('a', 't1'));
  assert.equal(event.seq, 1);
  assert.deepEqual(seen, [1]);
});

test('restoreSeq 只在更大时推进，用于恢复后继续编号', () => {
  const bus = new EventBus();
  bus.emit(started('a', 't1'));
  bus.restoreSeq('a', 10);
  const next = bus.emit(started('a', 't2'));
  assert.equal(next.seq, 11);
  bus.restoreSeq('a', 5);
  const later = bus.emit(started('a', 't3'));
  assert.equal(later.seq, 12);
});
