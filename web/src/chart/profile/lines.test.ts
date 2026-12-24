import { describe, expect, it } from 'vitest';
import { LABEL_HEIGHT, placeLabels, Touches, type Label } from './lines';

const list = (ranges: Array<[number, number]>) => {
  const bars = ranges.map(([low, high]) => ({ low, high }));
  let looked = 0;
  return {
    bars: new Proxy(bars, { get: (o, k) => (typeof k === 'string' && /^\d+$/.test(k) && looked++, Reflect.get(o, k)) }),
    add: (low: number, high: number) => bars.push({ low, high }),
    indexAt: (sec: number) => sec,
    looked: () => looked,
  };
};

describe('levels that go on until they are touched', () => {
  it('end at the first later bar that trades there', () => {
    const d = list([[1, 9], [1, 3], [4, 6], [1, 9]]);
    const touches = new Touches(d);
    expect(touches.find(0, 5, 5)).toBe(2);
    expect(touches.find(0, 3, 3)).toBe(1);
    expect(touches.find(0, 7, 8)).toBe(3);
    expect(touches.find(0, 10, 10)).toBe(-1);
  });

  it('look at new bars only, and again at the newest', () => {
    const d = list(Array.from({ length: 100 }, () => [1, 2] as [number, number]));
    const touches = new Touches(d);
    expect(touches.find(0, 5, 5)).toBe(-1);
    const before = d.looked();
    d.add(4, 6);
    expect(touches.find(0, 5, 5)).toBe(100);
    expect(d.looked() - before).toBeLessThan(8);
  });
});

describe('labels', () => {
  const label = (y: number, to = 500, from = 0): Label => ({ text: 'abcd', color: '', from, to, y });
  const place = (l: Label[]) => placeLabels(l, 500, 300, () => 40);

  it('never cover each other', () => {
    const out = place(Array.from({ length: 40 }, (_, i) => label(100 + (i % 7) * 3)));
    expect(out.length).toBeGreaterThan(5);
    for (const a of out) {
      for (const b of out) {
        if (a === b) continue;
        expect(a.x + a.width <= b.x || b.x + b.width <= a.x || Math.abs(a.top - b.top) >= LABEL_HEIGHT).toBe(true);
      }
    }
  });

  it('stay on their line, or are left out', () => {
    expect(place([label(100), label(100, 500, 420)])).toHaveLength(1);
    expect(place([label(100), label(100, 500, 390)])).toHaveLength(2);
    expect(place([label(-5), label(400)])).toHaveLength(0);
  });
});
