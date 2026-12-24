import { describe, expect, it } from 'vitest';
import type { ProfileBar } from './engine';
import { computeFootprint, directions, insideSizes, type Footprint } from './footprint';

/**
 * What the chart, `request.footprint` and the alerts must all give. The table is counted by
 * upstream/work/pine/testdata/footprint.py, which shares no code with any of them.
 */
interface Example {
  name: string;
  tick: number;
  ticks: number;
  imbalance: number;
  valueArea: number;
  /** For each bar of the chart its small ones: open, high, low, close, volume, bought */
  bars: Array<Array<[number, number, number, number, number, number | null]>>;
  want: Array<{ bought: number; sold: number; poc: number; val: number; vah: number; buyStacked: number; sellStacked: number; rows: number[][] }>;
}
const files = import.meta.glob('../../../../upstream/work/pine/testdata/footprint.json', { eager: true, import: 'default' });
const examples = Object.values(files)[0] as Example[];

const stacked = (f: Footprint, side: 'buyImbalance' | 'sellImbalance'): number => {
  let [n, run] = [0, 0];
  for (const r of [...f.rows, null]) {
    if (r?.[side]) run++;
    else {
      if (run >= 3) n += run;
      run = 0;
    }
  }
  return n;
};

describe('the footprint as scripts and alerts have it', () => {
  it('has a table', () => expect(examples.length).toBeGreaterThan(30));

  it.each(examples.map((e) => [e.name, e] as const))('%s', (_, e) => {
    const parts = e.bars.map((small, i) => small.map(([open, high, low, close, volume, buy], k): ProfileBar => ({ time: i * 3600 + k * 60, open, high, low, close, volume, ...(buy === null ? {} : { buy }) })));
    const ups = directions(parts.flat());
    let at = 0;
    parts.forEach((part, i) => {
      const want = e.want[i];
      const f = computeFootprint(part, { rowSize: e.tick * e.ticks, imbalance: e.imbalance, valueArea: e.valueArea }, ups.slice(at, (at += part.length)));
      if (!f) throw new Error('no footprint');
      const near = (got: number, wanted: number): void => expect(Math.abs(got - wanted)).toBeLessThan(1e-9 * Math.max(1, Math.abs(wanted)));
      expect(f.rows.map((r) => [Number(r.buyImbalance), Number(r.sellImbalance)])).toEqual(want.rows.map((r) => r.slice(3)));
      f.rows.forEach((r, k) => [r.price, r.bought, r.sold].forEach((v, j) => near(v, want.rows[k][j])));
      near(f.bought, want.bought);
      near(f.sold, want.sold);
      near(f.rows[f.pocRow].price, want.poc);
      near(f.rows[f.valRow].price, want.val);
      near(f.rows[f.vahRow].price + f.step, want.vah);
      expect([stacked(f, 'buyImbalance'), stacked(f, 'sellImbalance')]).toEqual([want.buyStacked, want.sellStacked]);
      expect(f.rows.filter((r) => r.stacked).length > 0).toBe(want.buyStacked + want.sellStacked > 0);
    });
  });

  it('is made of minutes up to days, of hours above', () => {
    expect(insideSizes(3600)).toBeUndefined();
    expect(insideSizes(4 * 3600)?.slice(0, 2)).toEqual(['1m', '1h']);
    expect(insideSizes(86400)?.[0]).toBe('1m');
    expect(insideSizes(7 * 86400)?.[0]).toBe('1h');
  });
});
