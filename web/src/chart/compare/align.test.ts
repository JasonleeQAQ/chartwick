import { describe, expect, it } from 'vitest';
import type { Bar } from '../../net/types';
import { AlignedBars, barKeys } from './align';

const NY = 'America/New_York';
const at = (iso: string): number => Date.parse(iso) / 1000;
const bar = (iso: string, close: number): Bar => ({ time: at(iso), open: close, high: close, low: close, close, volume: 1 });

const aligned = (tf: string, chart: string, own: string, bars: Bar[]): AlignedBars => {
  const a = new AlignedBars();
  a.setZones(tf, chart, own);
  a.merge(bars);
  return a;
};

describe('bars of two markets', () => {
  it('match days by date, not by time', () => {
    const a = aligned('1D', NY, 'UTC', [bar('2026-12-11T00:00Z', 1), bar('2026-12-12T00:00Z', 2), bar('2026-12-14T00:00Z', 3)]);
    expect(a.for(at('2026-12-11T14:30Z'))?.close).toBe(1);
    expect(a.for(at('2026-12-14T14:30Z'))?.close).toBe(3);
    // No bar of that day, no value: a holiday of the other market.
    expect(a.for(at('2026-12-15T14:30Z'))).toBeUndefined();
    expect(a.for(at('2026-12-10T14:30Z'))).toBeUndefined();
  });

  it('match a Tokyo day to the New York day of the same date', () => {
    const a = aligned('1D', NY, 'Asia/Tokyo', [bar('2026-12-14T00:00Z', 1), bar('2026-12-15T00:00Z', 2)]);
    expect(a.for(at('2026-12-15T14:30Z'))?.close).toBe(2);
  });

  it('match weeks and months whose first trading days differ', () => {
    const w = aligned('1W', NY, 'UTC', [bar('2026-09-07T00:00Z', 1), bar('2026-09-14T00:00Z', 2)]);
    // Monday was a holiday in New York.
    expect(w.for(at('2026-09-08T13:30Z'))?.close).toBe(1);
    const m = aligned('1M', NY, 'UTC', [bar('2026-10-01T00:00Z', 1), bar('2026-11-01T00:00Z', 2)]);
    expect(m.for(at('2026-11-02T14:30Z'))?.close).toBe(2);
    expect(m.for(at('2026-12-01T14:30Z'))).toBeUndefined();
  });

  it('match hours that begin at other minutes, but not over a gap', () => {
    const a = aligned('1h', NY, 'UTC', [bar('2026-12-14T14:00Z', 1), bar('2026-12-14T15:00Z', 2)]);
    expect(a.for(at('2026-12-14T14:30Z'))?.close).toBe(1);
    expect(a.for(at('2026-12-14T15:30Z'))?.close).toBe(2);
    expect(a.for(at('2026-12-14T16:30Z'))).toBeUndefined();
  });

  it('keep dates over a clock change', () => {
    const { key } = barKeys('1D', NY);
    // 1 November 2026: clocks go back in New York.
    expect(key(at('2026-11-02T14:30Z')) - key(at('2026-10-30T13:30Z'))).toBe(3);
  });

  it('merge pages in any order and take live bars', () => {
    const a = aligned('1m', NY, NY, [bar('2026-12-14T14:31Z', 2), bar('2026-12-14T14:32Z', 3)]);
    a.merge([bar('2026-12-14T14:30Z', 1), bar('2026-12-14T14:31Z', 9)]);
    expect([0, 1, 2].map((i) => a.at(i)?.close)).toEqual([1, 9, 3]);
    expect(a.push(bar('2026-12-14T14:32Z', 4))).toBe(true);
    expect(a.push(bar('2026-12-14T14:33Z', 5))).toBe(true);
    expect(a.push(bar('2026-12-14T14:30Z', 7))).toBe(false);
    expect(a.length).toBe(4);
    expect(a.for(at('2026-12-14T14:33Z'))?.close).toBe(5);
  });
});
