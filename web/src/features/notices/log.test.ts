import { describe, expect, it } from 'vitest';
import { KEY, MOST, NoticeLog } from './log';

function make(old?: string) {
  const kept = new Map<string, string>(old === undefined ? [] : [[KEY, old]]);
  let now = 100;
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  return { log: () => new NoticeLog(() => storage, () => now), tick: () => now++, kept };
}

describe('NoticeLog', () => {
  it('has the newest first and counts one that comes again', () => {
    const m = make();
    const log = m.log();
    log.add({ title: 'a', kind: 'error' });
    m.tick();
    log.add({ title: 'b' });
    log.add({ title: 'b' });
    expect(log.list.map((n) => [n.title, n.times, n.bad, n.at])).toEqual([['b', 2, false, 101], ['a', 1, true, 100]]);
    expect(log.unread).toBe(2);
    log.markRead();
    expect(log.unread).toBe(0);
    log.add({ title: 'b' });
    expect([log.unread, log.list[0].times]).toEqual([1, 3]);
  });

  it('comes back after a reload, without what a click did', () => {
    const m = make();
    const first = m.log();
    let ran = 0;
    first.add({ title: 'a', body: 'x', onClick: () => ran++ });
    const { id } = first.list[0];
    first.action(id)?.();
    expect(ran).toBe(1);
    const again = m.log();
    expect(again.list).toEqual(first.list);
    expect(again.action(id)).toBeUndefined();
    first.remove(id);
    expect([first.list.length, first.action(id)]).toEqual([0, undefined]);
  });

  it('keeps a bounded number and passes over what is damaged', () => {
    const m = make('[{"id":1},null,{"id":"n","at":1,"title":"ok","times":1,"bad":false,"read":true}]');
    const log = m.log();
    expect(log.list.map((n) => n.title)).toEqual(['ok']);
    for (let i = 0; i < MOST + 5; i++) log.add({ title: `t${i}` });
    expect(log.list.length).toBe(MOST);
    expect(new Set(log.list.map((n) => n.id)).size).toBe(MOST);
    expect(make('{').log().list).toEqual([]);
    const none = new NoticeLog(() => { throw new Error('no storage'); });
    none.add({ title: 'x' });
    expect(none.list.length).toBe(1);
  });
});
