import { describe, expect, it } from 'vitest';
import type { BoxObject, LineObject } from '../../net/types';
import { boxRect, fitText } from './boxes';
import { curveThrough, lineEnds } from './lines';
import { sizeToPx, wrapText, type Place } from './place';
import { segments, type Point } from './plots';

const place: Place = {
  from: 0,
  to: 100,
  spacing: 10,
  inSight: () => true,
  timeToX: (t, dx = 0) => (t + dx) * 10,
  priceToY: (p) => 100 - p,
  barByTime: () => undefined,
};
const scope = { hpr: 1, vpr: 1, width: 500, height: 100 };
const w = (s: string): number => s.length * 10;

describe('segments', () => {
  const p = (x: number, y: number, color: string | null = 'a'): Point => ({ x, y, color });
  it('colours the way to a point with the colour of that point', () => {
    expect(segments([p(0, 0), p(1, 1), p(2, 2, 'b')], false, false)).toEqual([
      { color: 'a', pts: [[0, 0], [1, 1]] },
      { color: 'b', pts: [[1, 1], [2, 2]] },
    ]);
  });
  it('joins over a gap, or breaks there', () => {
    const list = [p(0, 0), null, p(2, 2), p(3, 3)];
    expect(segments(list, false, false)).toEqual([{ color: 'a', pts: [[0, 0], [2, 2], [3, 3]] }]);
    expect(segments(list, true, false)).toEqual([{ color: 'a', pts: [[2, 2], [3, 3]] }]);
  });
  it('leaves out the way to a point without a colour', () => {
    expect(segments([p(0, 0), p(1, 1, null), p(2, 2)], false, false)).toEqual([{ color: 'a', pts: [[1, 1], [2, 2]] }]);
  });
  it('goes along and then up in steps', () => {
    expect(segments([p(0, 0), p(1, 5)], false, true)[0].pts).toEqual([[0, 0], [1, 0], [1, 5]]);
  });
});

describe('lineEnds', () => {
  const line = (over: Partial<LineObject>): LineObject => ({ t1: 10, y1: 10, t2: 20, y2: 20, style: 'solid', width: 1, ...over });
  it('goes on to the sides of the pane', () => {
    expect(lineEnds(line({ extend: 'both' }), place, scope)).toEqual({ x1: 0, y1: 100, x2: 500, y2: 50 });
    expect(lineEnds(line({ extend: 'right' }), place, scope)).toEqual({ x1: 100, y1: 90, x2: 500, y2: 50 });
  });
  it('knows left from right when the ends are the other way round', () => {
    expect(lineEnds(line({ t1: 20, y1: 20, t2: 10, y2: 10, extend: 'right' }), place, scope)).toEqual({ x1: 500, y1: 50, x2: 100, y2: 90 });
  });
});

describe('boxes', () => {
  const box = (over: Partial<BoxObject>): BoxObject => ({ t1: 10, t2: 20, top: 80, bottom: 60, ...over });
  it('reaches beyond the side it is extended to and is skipped out of sight', () => {
    expect(boxRect(box({}), place, scope)).toEqual({ left: 100, top: 20, width: 100, height: 20 });
    expect(boxRect(box({ extend: 'right' }), place, scope)?.width).toBe(410);
    expect(boxRect(box({ t1: 90, t2: 99 }), place, scope)).toBeNull();
  });
  it('chooses the largest text that fits', () => {
    const measure = (px: number, s: string): number => s.length * px;
    expect(fitText(box({ text: 'abcd', textSize: 'auto' }), 40, 40, measure)).toEqual({ px: 10, lines: ['abcd'] });
    expect(fitText(box({ text: 'abcd', textSize: 'normal' }), 40, 40, measure).px).toBe(14);
  });
});

describe('text', () => {
  it('wraps at words and cuts words that are too long', () => {
    expect(wrapText('one two three', 70, w)).toEqual(['one two', 'three']);
    expect(wrapText('abcdefgh', 30, w)).toEqual(['abc', 'def', 'gh']);
    expect(wrapText('a\nb', 100, w)).toEqual(['a', 'b']);
  });
  it('reads sizes by name and as numbers, alike', () => {
    expect([sizeToPx('tiny'), sizeToPx('huge'), sizeToPx('auto', 7)]).toEqual([8, 36, 7]);
    expect([sizeToPx('14'), sizeToPx('normal'), sizeToPx('30'), sizeToPx(undefined)]).toEqual([14, 14, 30, 11]);
  });
});

it('curves pass through their points', () => {
  const c = curveThrough([[0, 0], [10, 10], [20, 0]], false);
  expect(c).toHaveLength(2);
  expect(curveThrough([[0, 0], [10, 10], [20, 0]], true)).toHaveLength(3);
  expect(c[0][0]).toEqual([10 / 6, 10 / 6]);
});
