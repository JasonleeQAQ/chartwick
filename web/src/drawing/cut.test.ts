import { describe, expect, it } from 'vitest';
import { cutPoints } from './cut';
import { DAY, mockCtx, T0 } from './mock-context';
import { inPane, text } from './shapes';

const ctx = mockCtx();
const at = (x: number, y: number): { t: number; p: number } => ({ t: ctx.tf(x), p: ctx.p(y) });
const xs = (list: ReadonlyArray<{ t: number }>): number[] => list.map((a) => Math.round(((a.t - T0) / DAY) * ctx.spacing));

describe('partial eraser', () => {
  const line = [at(100, 200), at(300, 200)];
  it('takes a piece out of the middle of one long segment', () => {
    const out = cutPoints(line, { x: 200, y: 200 }, 10, ctx);
    expect(out.map(xs)).toEqual([[100, 190], [210, 300]]);
  });
  it('shortens an end', () => {
    expect(cutPoints(line, { x: 100, y: 200 }, 10, ctx).map(xs)).toEqual([[110, 300]]);
  });
  it('leaves nothing of a line inside, and all of one outside', () => {
    expect(cutPoints([at(100, 200), at(105, 200)], { x: 102, y: 200 }, 10, ctx)).toEqual([]);
    expect(cutPoints(line, { x: 200, y: 260 }, 10, ctx)).toEqual([line]);
  });
});

describe('labels at the edge', () => {
  const view = { w: 400, measure: (s: string) => s.length * 6 };
  const label = (x: number) => text(x, 50, '1234567890', 12, '#fff', { h: 'center' });
  it('moves a label inwards while its drawing is in the pane', () => {
    expect(inPane(label(390), 300, 480, view).x).toBe(400 - 4 - 30);
    expect(inPane(label(10), -80, 100, view).x).toBe(34);
    expect(inPane(label(200), 100, 300, view).x).toBe(200);
  });
  it('lets it go with a drawing that is out of sight', () => {
    expect(inPane(label(500), 450, 550, view).x).toBe(500);
  });
});
