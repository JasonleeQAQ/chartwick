import { describe, expect, it } from 'vitest';
import { SessionClock } from '../sessions';
import { RANGES } from './range-list';
import { firstOfDays, rangeStart } from './ranges';
import { zoomAround } from './wheel';

const at = (iso: string): number => Date.parse(iso) / 1000;
const def = (id: string) => RANGES.find((r) => r.id === id)!;
const iso = (sec: number): string => new Date(sec * 1000).toISOString();

describe('ranges', () => {
  const last = at('2026-12-31T00:00:00Z');
  it('go back whole months and keep to the length of a month', () => {
    expect(iso(rangeStart(def('1M'), last, 'UTC'))).toBe('2026-11-30T00:00:00.000Z');
    expect(iso(rangeStart(def('1Y'), last, 'UTC'))).toBe('2025-12-31T00:00:00.000Z');
    expect(iso(rangeStart(def('6M'), at('2026-12-21T15:30Z'), 'America/New_York'))).toBe('2026-06-21T05:00:00.000Z');
  });
  it('start the year at 1 January in the zone of the chart', () => {
    expect(iso(rangeStart(def('YTD'), at('2026-03-05T14:30Z'), 'UTC'))).toBe('2026-01-01T00:00:00.000Z');
    // 1 January there, still 2025 in UTC minus the offset
    expect(iso(rangeStart(def('YTD'), at('2026-01-01T02:00Z'), 'America/New_York'))).toBe('2025-01-01T05:00:00.000Z');
  });
  it('count trading days, not calendar days', () => {
    const clock = new SessionClock({ symbol: 'US:X', kind: 'stock', timezone: 'America/New_York' });
    const times = ['2026-12-17T15:00Z', '2026-12-18T15:00Z', '2026-12-18T16:00Z', '2026-12-21T15:00Z', '2026-12-21T16:00Z'].map(at);
    expect(firstOfDays(times, 1, clock)).toBe(3);
    expect(firstOfDays(times, 2, clock)).toBe(1);
    expect(firstOfDays(times, 9, clock)).toBe(0);
    expect(firstOfDays([], 1, clock)).toBe(0);
  });
});

it('zooming around a bar leaves it where it is', () => {
  const r = zoomAround({ from: 0, to: 100 }, 25, 0.5);
  expect(r).toEqual({ from: 12.5, to: 62.5 });
  expect((25 - r.from) / (r.to - r.from)).toBe(0.25);
});
