import { describe, expect, it } from 'vitest';
import { bunchMiddle, bunchStood, countText } from './bunch';
import { bunchMarks, type Mark } from './marks';
import type { ChartEvent } from './source';

const e = (id: string): ChartEvent => ({ id, kind: 'news', date: '2026-01-05', letter: 'N', color: '#546e7a', title: id, rows: [] });
const mark = (at: number, n = 1): Mark => ({ at, events: Array.from({ length: n }, (_, i) => e(`${at}/${i}`)) });
const shape = (marks: Mark[], spacing: number) => bunchMarks(marks, spacing).map((b) => [b.at, b.parts.map((p) => p.at), b.many]);

describe('marks on the time axis', () => {
  it('stay alone where there is room', () => {
    expect(shape([mark(1), mark(3)], 8)).toEqual([[1, [1], false], [3, [3], false]]);
  });
  it('join the newest one they would cover, and no longer chain than a mark is wide', () => {
    expect(shape([mark(0), mark(1), mark(2), mark(3)], 8)).toEqual([[1, [0, 1], true], [3, [2, 3], true]]);
  });
  it('are a number when one bar has more than fit above each other', () => {
    expect(shape([mark(0, 4), mark(50, 5)], 8)).toEqual([[0, [0], false], [50, [50], true]]);
  });
  it('never stand closer than a mark is wide', () => {
    const list = bunchMarks(Array.from({ length: 400 }, (_, i) => mark(i)), 0.7);
    list.slice(1).forEach((b, i) => expect((b.at - list[i].at) * 0.7).toBeGreaterThanOrEqual(16));
    expect(list.flatMap((b) => b.parts).length).toBe(400);
  });
});

describe('arrows at the bars', () => {
  const at = (x: number, y: number, dir: 1 | -1 = 1) => ({ x, y, dir, size: 15 });
  it('join sideways only at the same height and on the same side', () => {
    const near = [at(0, 100), at(8, 104)];
    expect(bunchStood(near, 14, 3)).toEqual({ alone: [], bunches: [near] });
    const apart = [at(0, 100), at(8, 140)];
    expect(bunchStood(apart, 14, 3).bunches).toEqual([]);
    expect(bunchStood([at(0, 100), at(8, 100, -1)], 14, 3).alone.length).toBe(2);
    expect(bunchStood([at(0, 100), at(20, 100)], 14, 3).alone.length).toBe(2);
  });
  it('of one bar stand above each other up to a height', () => {
    const three = [at(0, 100), at(0, 115), at(0, 130)];
    expect(bunchStood(three, 14, 3).alone).toEqual(three);
    const four = [...three, at(0, 145)];
    expect(bunchStood(four, 14, 3).bunches).toEqual([four]);
    expect(bunchMiddle(four)).toEqual({ x: 0, y: 106 });
  });
  it('shortens the number', () => expect([countText(99), countText(100)]).toEqual(['99', '99+']));
});
