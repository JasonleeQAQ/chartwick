import { describe, expect, it } from 'vitest';
import type { FillResult, IndicatorRunResult } from '../../net/types';
import { drawFill } from './fills';
import type { Place, Scope } from './place';

/** Notes the shapes that are filled: their style and corners. */
function recorder(): { ctx: CanvasRenderingContext2D; shapes: Array<{ style: string; at: string }> } {
  const shapes: Array<{ style: string; at: string }> = [];
  let path: string[] = [];
  const ctx = {
    fillStyle: { name: '' },
    createLinearGradient: (_x: number, y0: number, _x1: number, y1: number) => {
      const g = { name: `${y0}-${y1}`, addColorStop: (_at: number, c: string) => void (g.name += ` ${c}`) };
      return g;
    },
    beginPath: () => (path = []),
    moveTo: (x: number, y: number) => path.push(`${x},${y}`),
    lineTo: (x: number, y: number) => path.push(`${x},${y}`),
    closePath: () => undefined,
    fill: () => shapes.push({ style: ctx.fillStyle.name, at: path.join(' ') }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, shapes };
}

const place: Place = { timeToX: (t) => t, priceToY: (p) => 100 - p, barByTime: () => undefined, from: 0, to: 99, spacing: 1, inSight: () => true };

function draw(a: Array<number | null>, fill: Partial<FillResult>): Array<{ style: string; at: string }> {
  const { ctx, shapes } = recorder();
  const res = {
    t: a.map((_, i) => i),
    plots: [{ index: 0, values: a }, { index: 1, values: a.map(() => 50) }],
  } as unknown as IndicatorRunResult;
  drawFill({ ctx, hpr: 1, vpr: 1, width: 100, height: 100 } as Scope, place, res, { a: 0, b: 1, gradient: true, topColor: 'red', bottomColor: 'blue', ...fill } as FillResult);
  return shapes;
}

const same = (v: number, n: number): number[] => Array.from({ length: n }, () => v);

describe('gradient fills', () => {
  it('makes one shape of bars with the same gradient', () => {
    const shapes = draw([60, 70, 40, 80], { topValues: same(90, 4), bottomValues: same(50, 4) });
    expect(shapes).toEqual([{ style: '10-50 red blue', at: '0,40 1,30 2,60 3,20 3,50 2,50 1,50 0,50' }]);
  });

  it('starts anew after a gap and where the gradient changes, without a slit between the two', () => {
    const gap = draw([60, 70, null, 80, 90], { topValues: same(90, 5), bottomValues: same(50, 5) });
    expect(gap.map((s) => s.at)).toEqual(['0,40 1,30 1,50 0,50', '3,20 4,10 4,50 3,50']);
    const colours = draw([60, 70, 80], { topValues: same(90, 3), bottomValues: same(50, 3), topColors: ['red', 'red', 'green'] });
    expect(colours).toEqual([
      { style: '10-50 red blue', at: '0,40 1,30 1,50 0,50' },
      { style: '10-50 green blue', at: '1,30 2,20 2,50 1,50' },
    ]);
  });

  it('follows each bar when the script gives no limits', () => {
    expect(draw([60, 70, 80], {}).map((s) => s.style)).toEqual(['30-50 red blue', '20-50 red blue']);
  });
});
