import { describe, expect, it } from 'vitest';
import { docId, intervalModeOf, mergeDocs, newId, normalizeDoc, visibilityFor, visibleOn, withoutLoops, type Drawing, type DrawingsDoc } from './model';

const d = (id: string, mod: number, over: Partial<Drawing> = {}): Drawing => ({ id, tool: 'ray', pane: 'main', points: [{ t: 1, p: 1 }], style: {}, z: 0, createdAt: 0, mod, ...over });
const doc = (items: Drawing[], gone = {}): DrawingsDoc => ({ v: 1, items, groups: [], gone });
const ids = (x: DrawingsDoc): string[] => x.items.map((i) => i.id).sort();

describe('groups inside each other in a circle', () => {
  const g = (id: string, parent?: string) => ({ id, name: id, parent });
  it('are opened at one place, those around and beside stay', () => {
    const got = withoutLoops([g('x', 'a'), g('a', 'b'), g('b', 'c'), g('c', 'a'), g('self', 'self'), g('in', 'out'), g('out')]);
    expect(got.map((i) => i.parent)).toEqual(['a', 'b', 'c', undefined, undefined, 'out', undefined]);
  });
  it('are repaired in a stored document and when two devices make one together', () => {
    expect(normalizeDoc({ groups: [g('a', 'b'), g('b', 'a')] }).groups?.filter((i) => i.parent)).toHaveLength(1);
    const side = (...groups: Array<{ id: string; name: string; parent?: string; mod: number }>): DrawingsDoc => ({ ...doc([]), groups });
    const both = mergeDocs(side({ ...g('a', 'b'), mod: 2 }, { ...g('b'), mod: 1 }), side({ ...g('a'), mod: 1 }, { ...g('b', 'a'), mod: 2 }));
    expect(both.groups?.filter((i) => i.parent)).toHaveLength(1);
  });
});

describe('merging two tabs', () => {
  it('keeps what each side added and the newer version of what both have', () => {
    const m = mergeDocs(doc([d('a', 5, { text: 'theirs' }), d('b', 1)]), doc([d('a', 4, { text: 'mine' }), d('c', 1)]));
    expect(ids(m)).toEqual(['a', 'b', 'c']);
    expect(m.items.find((x) => x.id === 'a')?.text).toBe('theirs');
  });
  it('does not bring back what the other side removed', () => {
    expect(ids(mergeDocs(doc([], { a: 6 }), doc([d('a', 5), d('b', 1)])))).toEqual(['b']);
  });
  it('lets a later edit or an undone removal win over the removal', () => {
    const m = mergeDocs(doc([], { a: 6 }), doc([d('a', 7)]));
    expect(ids(m)).toEqual(['a']);
    expect(m.gone).toEqual({});
  });
  it('takes no id for removed that every object has', () => {
    for (const id of ['constructor', '__proto__', 'toString']) {
      expect(ids(mergeDocs(doc([d(id, 1)]), doc([d(id, 1)])))).toEqual([id]);
      const odd = normalizeDoc({ items: [{ id, bad: 1 }] });
      expect(mergeDocs(odd, odd).unread).toEqual([{ id, bad: 1 }]);
    }
  });
});

describe('documents', () => {
  it('drops what cannot be drawn', () => {
    const n = normalizeDoc({ items: [d('ok', 1), { id: 'x' }, d('nan', 1, { points: [{ t: 1, p: NaN }] }), null], gone: { z: 'no', y: 3 } });
    expect(ids(n)).toEqual(['ok']);
    expect(n.gone).toEqual({ y: 3 });
    expect(normalizeDoc(null).items).toEqual([]);
  });
  it('makes ids the server accepts', () => {
    expect(docId('l-1', 'US:SPY')).toBe('l-1~US:SPY');
    expect(docId('l-1', 'US:SPY/QQQ*2')).toMatch(/^[\w.:~|-]+$/);
    expect(new Set(Array.from({ length: 500 }, () => newId())).size).toBe(500);
  });
});

describe('visibility per interval', () => {
  it('follows the four shortcuts', () => {
    const on = (mode: Parameters<typeof visibilityFor>[0], tf: string): boolean => visibleOn(visibilityFor(mode, '15m'), tf);
    expect([on('current', '15m'), on('current', '5m'), on('current', '1D')]).toEqual([true, false, false]);
    expect([on('currentAndAbove', '5m'), on('currentAndAbove', '30m'), on('currentAndAbove', '1D')]).toEqual([false, true, true]);
    expect([on('currentAndBelow', '5m'), on('currentAndBelow', '30m'), on('currentAndBelow', '1h')]).toEqual([true, false, false]);
    expect(on('all', '3M')).toBe(true);
  });
  it('recognises them again', () => {
    for (const m of ['current', 'currentAndAbove', 'currentAndBelow', 'all'] as const) expect(intervalModeOf(visibilityFor(m, '1h'), '1h')).toBe(m);
    expect(intervalModeOf({ m: { on: true, min: 3, max: 7 } }, '1h')).toBeNull();
  });
});
