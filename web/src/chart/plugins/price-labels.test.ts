import { describe, expect, it } from 'vitest';
import type { DisplayBar } from '../data';
import { previousClose, SessionClock } from '../sessions';
import { countdownColors, visibleStats } from './price-labels';
import { shadeRuns } from './session-shade';

const at = (iso: string): number => Date.parse(iso) / 1000;
const clock = new SessionClock({
  symbol: 'US:X',
  kind: 'stock',
  timezone: 'America/New_York',
  hours: { regular: [['09:30', '16:00']], extended: [['04:00', '09:30'], ['16:00', '20:00']], weekend: false, allDay: false },
});

describe('previous close', () => {
  const bars = [
    { time: at('2026-12-18T20:30Z'), close: 10 },
    { time: at('2026-12-18T21:30Z'), close: 11 },
    { time: at('2026-12-21T13:00Z'), close: 12 },
    { time: at('2026-12-21T14:30Z'), close: 13 },
  ];
  it('is the regular close of the day before, over a weekend and past late trading', () => {
    expect(previousClose(bars, '1h', clock)).toBe(10);
  });
  it('of longer bars is the bar before', () => {
    expect(previousClose(bars, '1D', clock)).toBe(12);
    expect(previousClose(bars.slice(0, 1), '1D', clock)).toBeNull();
    expect(previousClose([], '1h', clock)).toBeNull();
  });
});

it('high, low and average count only the bars on screen', () => {
  const b = (high: number, low: number, close: number): DisplayBar => ({ time: 0, open: 0, volume: 0, srcFrom: 0, srcTo: 0, high, low, close });
  const bars = [b(99, 1, 50), b(12, 8, 10), b(15, 9, 14)];
  expect(visibleStats(bars, 1, 5)).toEqual({ high: 15, low: 8, average: 12 });
  expect(visibleStats(bars, 3, 5)).toBeNull();
});

it('shades neighbouring bars outside regular hours as one run', () => {
  const times = ['12:00', '13:00', '14:30', '20:30', '21:30', '22:30'].map((h) => at(`2026-12-21T${h}Z`));
  expect(shadeRuns(times, clock)).toEqual([
    { from: 0, to: 1, kind: 'pre' },
    { from: 4, to: 5, kind: 'post' },
  ]);
  expect(shadeRuns(times, new SessionClock(null))).toEqual([]);
});

it('writes the time left so that it can be read on white candles and on black ones', () => {
  const s = { up: '#ffffff', down: '#000000' };
  expect(countdownColors({ open: 1, close: 2 }, s)).toEqual({ back: '#ffffff', text: '#131722' });
  expect(countdownColors({ open: 2, close: 1 }, s)).toEqual({ back: '#000000', text: '#ffffff' });
});
