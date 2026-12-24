import { describe, expect, it } from 'vitest';
import type { SymbolInfo } from '../net/types';
import { marketOf } from './trading-days';

const stock: SymbolInfo = {
  symbol: 'US:SPY',
  kind: 'stock',
  timezone: 'America/New_York',
  hours: { regular: [['09:30', '16:00']], extended: [['04:00', '09:30'], ['16:00', '20:00']], weekend: false, allDay: false },
};
const coin: SymbolInfo = { symbol: 'BTCUSDT', kind: 'crypto', timezone: 'UTC', hours: { regular: [], extended: [], weekend: true, allDay: true } };
const future: SymbolInfo = { symbol: 'ES', kind: 'future', timezone: 'America/New_York', hours: { regular: [['18:00', '17:00']], extended: [], weekend: false, allDay: false } };
const at = (iso: string): number => Date.parse(iso) / 1000;
const iso = (sec: number): string => new Date(sec * 1000).toISOString().slice(0, 16);

describe('trading days of a US stock', () => {
  const { days, contract } = marketOf(stock);
  it('lets nights, weekends and holidays pass without counting', () => {
    expect(contract).toBe(100);
    expect(days.aYear).toBe(252);
    // Friday's close to Monday's open
    expect(days.between(at('2026-12-18T21:00Z'), at('2026-12-21T14:30Z'))).toBeCloseTo(0, 9);
    // From open to open over a week with Christmas on its Friday
    expect(days.between(at('2026-12-21T14:30Z'), at('2026-12-28T14:30Z'))).toBeCloseTo(4, 9);
    expect(days.between(at('2026-12-28T14:30Z'), at('2026-12-21T14:30Z'))).toBeCloseTo(-4, 9);
    // Half of a day's 6.5 hours
    expect(days.between(at('2026-12-21T14:30Z'), at('2026-12-21T17:45Z'))).toBeCloseTo(0.5, 9);
  });
  it('counts whole days for daily steps, whatever the clocks do', () => {
    // 24 hours each from an opening in October to one in November
    const open = at('2026-10-26T13:30Z');
    expect(days.whole(open, open + 14 * 86_400)).toBe(10);
    expect(days.between(open, open + 14 * 86_400)).toBeLessThan(10.01);
    expect(days.whole(open, open + 3600)).toBe(0);
  });
  it('has 250 to 253 of them in every year', () => {
    for (let y = 2015; y < 2035; y++) {
      const n = days.between(at(`${y}-01-01T00:00Z`), at(`${y + 1}-01-01T00:00Z`));
      expect(n).toBeGreaterThanOrEqual(249.99);
      expect(n).toBeLessThanOrEqual(253.01);
    }
  });
  it('ends options with the trading of their day, also in summer, on short days and before a holiday', () => {
    expect(iso(days.closing(at('2026-12-18T15:00Z')))).toBe('2026-12-18T21:00');
    expect(iso(days.closing(at('2026-07-15T15:00Z')))).toBe('2026-07-15T20:00');
    expect(iso(days.closing(at('2026-12-24T15:00Z')))).toBe('2026-12-24T18:00');
    // A Saturday, and Good Friday
    expect(iso(days.closing(at('2026-12-19T15:00Z')))).toBe('2026-12-18T21:00');
    expect(iso(days.closing(at('2026-04-03T15:00Z')))).toBe('2026-04-02T20:00');
    expect(iso(days.after(at('2026-12-24T19:00Z'), 1))).toBe('2026-12-28T21:00');
  });
  it('reads a date back as it wrote it', () => {
    const end = days.closingOn('2027-01-15') ?? 0;
    expect(iso(end)).toBe('2027-01-15T21:00');
    expect(days.dateOf(end)).toBe('2027-01-15');
    expect(days.closingOn('soon')).toBeNull();
  });
  it('does not count for ever for a damaged time', () => {
    const start = performance.now();
    expect(Number.isFinite(days.between(at('2026-12-18T21:00Z'), 9e11))).toBe(true);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

it('counts every day for coins, which expire at 08:00 UTC', () => {
  const { days, contract } = marketOf(coin);
  expect(contract).toBe(1);
  expect(days.aYear).toBe(365);
  expect(days.between(at('2026-12-18T00:00Z'), at('2026-12-28T12:00Z'))).toBeCloseTo(10.5, 9);
  expect(iso(days.closing(at('2026-12-20T23:00Z')))).toBe('2026-12-20T08:00');
});

it('counts the evening of a future to the day after', () => {
  const { days } = marketOf(future);
  // Sunday evening is Monday's trading.
  const [open, close] = [at('2026-12-13T23:00Z'), at('2026-12-14T22:00Z')];
  expect(days.between(open, close)).toBeCloseTo(1, 9);
  expect(days.closing(open + 3600)).toBe(close);
  expect(days.between(at('2026-12-11T22:00Z'), open)).toBeCloseTo(0, 9);
  expect(days.whole(open, open + 86_400)).toBe(1);
  expect(days.whole(open - 2 * 86_400, open)).toBe(0);
  expect(days.whole(open, open + 7 * 86_400)).toBe(5);
});
