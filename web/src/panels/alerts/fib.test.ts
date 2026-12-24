import { describe, expect, it } from 'vitest';
import type { AlertDrawing } from '../../net/types';
import { settle } from './draft';
import { shownLevels } from './drawings';
import { anyLevels, ratioPrice } from './fib';

const at = (prices: number[], more: Partial<AlertDrawing> = {}): AlertDrawing => ({ shape: 'levels', points: prices.map((p, t) => ({ t, p })), ...more });

describe('levels of a Fibonacci drawing', () => {
  it('counts from the second point back to the first, or on from the third', () => {
    expect(ratioPrice(at([100, 200]), 0.25)).toBe(175);
    expect(ratioPrice(at([100, 200], { reverse: true }), 0.25)).toBe(125);
    expect(ratioPrice(at([100, 200, 150]), 1)).toBe(250);
    expect(ratioPrice(at([100, 400], { logLevels: true, logScale: true }), 0.5)).toBeCloseTo(200);
  });

  it('any of them only on the plain price, one of them otherwise', () => {
    const drawing = at([100, 200], { level: 0.5, levels: [0, 0.5, 1] });
    const right = { type: 'drawing' as const, drawing };
    expect(anyLevels(drawing)).toEqual([0, 0.5, 1]);
    expect(anyLevels({ ...drawing, levels: [] })).toBeNull();
    expect(settle({ left: { type: 'price' }, op: 'greater', right }, 3)).toEqual({ left: { type: 'price' }, op: 'crossing', right });
    const one = settle({ left: { type: 'price', field: 'high' }, op: 'greater', right }, 3);
    expect([one.op, anyLevels(one.right?.drawing), one.right?.drawing?.level]).toEqual(['greater', null, 0.5]);
  });

  it('keeps the levels it has while the drawing is not on the chart', () => {
    expect(shownLevels(null, at([100, 200], { id: 'x', levels: [0.3, 0.7] }))).toEqual([0.3, 0.7]);
    expect(shownLevels(null, at([100, 200], { level: 0.33 }))).not.toContain(0.33);
  });
});
