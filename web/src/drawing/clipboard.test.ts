import { describe, expect, it } from 'vitest';
import './tools';
import { freshGroups, moveTo, parseClip, wholeGroups } from './clipboard';
import type { Drawing, DrawingGroup } from './model';

const d = (id: string, group?: string): Drawing => ({ id, tool: 'ray', pane: 'main', points: [{ t: 1, p: 1 }], style: {}, z: 0, createdAt: 0, ...(group && { group }) });
const groups: DrawingGroup[] = [{ id: 'g', name: 'Outer', mod: 4 }, { id: 'h', name: 'Inner', parent: 'g' }, { id: 'one', name: 'One' }];
const list = [d('a', 'g'), d('b', 'h'), d('c', 'h'), d('x', 'one'), d('y')];
const members = (id: string): Drawing[] => list.filter((i) => i.group === id || (id === 'g' && i.group === 'h'));

describe('groups on the clipboard', () => {
  it('go along when all of them are taken, the inner ones inside', () => {
    expect(wholeGroups(groups, members, ['a', 'b', 'c', 'y'])).toEqual([{ id: 'g', name: 'Outer' }, { id: 'h', name: 'Inner', parent: 'g' }]);
  });
  it('are left when only a part is taken; an inner one then stands alone', () => {
    expect(wholeGroups(groups, members, ['a', 'b'])).toEqual([]);
    expect(wholeGroups(groups, members, ['b', 'c'])).toEqual([{ id: 'h', name: 'Inner' }]);
  });
  it('of a single drawing go along only when the group was meant', () => {
    expect(wholeGroups(groups, members, ['x'])).toEqual([]);
    expect(wholeGroups(groups, members, ['x'], ['one'])).toEqual([{ id: 'one', name: 'One' }]);
  });
  it('get new names each time they are pasted', () => {
    const [p, q] = [freshGroups(groups), freshGroups(groups)];
    expect(p.groups[1].parent).toBe(p.groups[0].id);
    expect(new Set([...p.groups, ...q.groups].map((g) => g.id)).size).toBe(6);
    expect([p.idOf('h'), p.idOf('gone'), p.idOf(undefined)]).toEqual([p.groups[1].id, undefined, undefined]);
  });
  it('are read back, broken ones left out, and a clip of an earlier version has none', () => {
    const clip = (more: object): string => JSON.stringify({ type: 'chartwick-drawings', v: 1, symbol: 'US:TEST', items: [d('a', 'g')], ...more });
    expect(parseClip(clip({ groups: [groups[0], { id: 5 }, null] }))?.groups?.map((g) => g.id)).toEqual(['g']);
    expect(parseClip(clip({}))?.groups).toBeUndefined();
    expect(parseClip(clip({ groups: 'x' }))?.groups).toBeUndefined();
    expect(parseClip('something else')).toBeNull();
    expect(parseClip(clip({ type: 'mycharts-drawings' }))).toEqual(parseClip(clip({})));
    expect(parseClip(clip({ type: 'other', symbol: 'chartwick-drawings' }))).toBeNull();
  });
});

describe('groups in a text from elsewhere', () => {
  const read = (items: Drawing[], list: object[]): DrawingGroup[] | undefined => parseClip(JSON.stringify({ type: 'chartwick-drawings', v: 1, symbol: 'X', items, groups: list }))?.groups;
  it('are taken only around a pasted drawing, with short names', () => {
    expect(read([d('a', 'h')], [...groups, { id: 'long', name: 'x' }])?.map((g) => g.id)).toEqual(['h', 'g']);
    expect(read([d('a', 'g')], [{ id: 'g', name: 'x'.repeat(5000) }])?.[0].name).toHaveLength(100);
  });
  it('never lie inside each other in a circle', () => {
    const got = read([d('a', 'p'), d('b', 'q')], [{ id: 'p', name: 'P', parent: 'q' }, { id: 'q', name: 'Q', parent: 'p' }]) ?? [];
    expect(got).toHaveLength(2);
    expect(got.filter((g) => g.parent)).toHaveLength(1);
  });
  it('are 200 at most', () => {
    const chain = Array.from({ length: 1000 }, (_, i) => ({ id: `g${i}`, name: 'G', ...(i > 0 && { parent: `g${i - 1}` }) })).reverse();
    const got = read([d('a', 'g999')], chain) ?? [];
    expect(got).toHaveLength(200);
    expect(got.at(-1)?.parent).toBeUndefined();
  });
});

describe('where it goes', () => {
  it('on another symbol keeps the proportions around the middle of the view', () => {
    const to = moveTo([90, 110], { low: 900, high: 1100 }, true);
    expect([to(90), to(100), to(110)]).toEqual([900, 1000, 1100]);
  });
  it('from a pane that is not there fills the middle half, also around zero', () => {
    const to = moveTo([-5, 5], { low: 100, high: 200 }, false);
    expect([to(-5), to(0), to(5)]).toEqual([125, 150, 175]);
    expect(moveTo([7], { low: 100, high: 200 }, false)(7)).toBe(150);
  });
});
