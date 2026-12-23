import { describe, expect, it } from 'vitest';
import type { AlertItem } from '../../net/types';
import { decimalsOf, LABEL_H, layoutLevels, withValue, type Level } from './levels';

const level = (value: number): Level => ({ alert: { id: String(value) } as AlertItem, at: 0, side: 'right', value, pane: 'main', title: 'x' });
/** 100 px high, showing the prices 0 to 100 */
const lay = (values: number[], upright = true) => layoutLevels(values.map(level), 100, 400, (l) => (upright ? 100 - l.value : l.value), () => 80, upright);

describe('alert lines', () => {
  it('counts what is outside instead of drawing it, the nearest first', () => {
    const r = lay([150, 50, 120, -5, -90]);
    expect(r.lines.map((p) => p.level.value)).toEqual([50]);
    expect(r.above.map((l) => l.value)).toEqual([120, 150]);
    expect(r.below.map((l) => l.value)).toEqual([-5, -90]);
    const down = lay([150, 120, -5, -90], false);
    expect(down.above.map((l) => l.value)).toEqual([-5, -90]);
    expect(down.below.map((l) => l.value)).toEqual([120, 150]);
  });

  it('keeps labels from covering one another', () => {
    const { lines } = lay([50, 52, 54, 90]);
    for (const a of lines) {
      for (const b of lines) {
        if (a === b) continue;
        const apart = a.box.x + a.box.w <= b.box.x || b.box.x + b.box.w <= a.box.x || Math.abs(a.box.y - b.box.y) >= LABEL_H;
        expect(apart).toBe(true);
      }
    }
  });

  it('keeps labels inside the pane', () => {
    for (const p of lay([0, 100]).lines) {
      expect(p.box.y).toBeGreaterThanOrEqual(0);
      expect(p.box.y + p.box.h).toBeLessThanOrEqual(100);
    }
  });

  it('takes no precision from a script that names none', () => {
    expect([-1, undefined, 0, 2, 12].map(decimalsOf)).toEqual([undefined, undefined, 0, 2, 8]);
  });

  it('changes only the side that was dragged', () => {
    const conditions = [{ left: { type: 'price' as const }, op: 'inside' as const, right: { type: 'value' as const, value: 1 }, right2: { type: 'value' as const, value: 2 } }];
    expect(withValue({ conditions } as AlertItem, { at: 0, side: 'right2' }, 3)[0]).toMatchObject({ right: { value: 1 }, right2: { value: 3 } });
  });
});
