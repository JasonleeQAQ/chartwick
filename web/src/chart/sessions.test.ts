import { describe, expect, it } from 'vitest';
import type { SymbolInfo } from '../net/types';
import { barEnd, countdownText } from './market-time';
import { SessionClock, usCalendar } from './sessions';

const at = (iso: string): number => Date.parse(iso) / 1000;
const info = (o: Partial<SymbolInfo>): SymbolInfo => ({ symbol: 'X', ...o }) as SymbolInfo;
const stock = new SessionClock(
  info({ kind: 'stock', timezone: 'America/New_York', hours: { regular: [['09:30', '16:00']], extended: [['04:00', '09:30'], ['16:00', '20:00']], weekend: false, allDay: false } }),
);
const future = new SessionClock(
  info({ kind: 'future', timezone: 'America/New_York', hours: { regular: [['09:30', '16:00']], extended: [['18:00', '17:00']], weekend: false, allDay: false } }),
);
const coin = new SessionClock(info({ kind: 'crypto', timezone: 'UTC', hours: { regular: [['00:00', '24:00']], extended: [], weekend: true, allDay: true } }));
const unknown = new SessionClock(null);
const iso = (sec: number | null): string | null => (sec === null ? null : new Date(sec * 1000).toISOString().slice(0, 16));
// Not a plain import: see hours.test.ts.
const files = import.meta.glob('../../../upstream/work/market/testdata/nyse-closed.txt', { eager: true, query: '?raw', import: 'default' });
const days = (set: Set<number>): string[] => Array.from(set, (d) => new Date(d * 86_400_000).toISOString().slice(0, 10)).sort();

describe('US exchange calendar', () => {
  it('has the holidays of 2026', () => {
    expect(days(usCalendar(2026).closed)).toEqual([
      '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
    ]);
    // The 4th is a Saturday, so the 3rd is the holiday and no short day.
    expect(days(usCalendar(2026).early)).toEqual(['2026-11-27', '2026-12-24']);
  });
  it('has the short days of 2025, and does not make up for New Year on a Saturday', () => {
    expect(days(usCalendar(2025).early)).toEqual(['2025-07-03', '2025-11-28', '2025-12-24']);
    expect(days(usCalendar(2022).closed)).not.toContain('2021-12-31');
    expect(days(usCalendar(2027).closed)).toEqual(expect.arrayContaining(['2027-03-26', '2027-07-05', '2027-12-24']));
  });
  it('has the short day after a Thanksgiving on the last of November', () => {
    // The server has the same days (uscalendar_test.go).
    expect(days(usCalendar(1933).early)).toEqual(['1933-07-03', '1933-12-01']);
    expect(days(usCalendar(1939).early)).toEqual(['1939-07-03', '1939-11-24']);
  });
  it('has the holidays of every year since 1928', () => {
    const years = (Object.values(files)[0] as string).split('\n').filter((l) => /^\d/.test(l)).map((l) => l.split(' '));
    expect(years).toHaveLength(98);
    for (const [y, ...all] of years) expect(days(usCalendar(Number(y)).closed), y).toEqual(all.filter((d) => !d.endsWith('*')).map((d) => `${y}-${d}`));
  });
});

describe('phases', () => {
  it('of a stock', () => {
    expect(stock.phase(at('2026-12-22T14:29:59Z'))).toBe('pre');
    expect(stock.phase(at('2026-12-22T14:30:00Z'))).toBe('regular');
    expect(stock.phase(at('2026-12-22T21:00:00Z'))).toBe('post');
    expect(stock.phase(at('2026-12-23T01:00:00Z'))).toBe('closed');
    expect(stock.phase(at('2026-12-19T15:00:00Z'))).toBe('closed');
    expect(stock.phase(at('2026-12-25T15:00:00Z'))).toBe('closed');
  });
  it('of a short day', () => {
    expect(stock.phase(at('2026-12-24T17:59:00Z'))).toBe('regular');
    expect(stock.phase(at('2026-12-24T18:00:00Z'))).toBe('post');
    expect(stock.phase(at('2026-12-24T22:00:00Z'))).toBe('closed');
  });
  it('follow daylight saving', () => {
    expect(stock.phase(at('2026-07-01T13:30:00Z'))).toBe('regular');
    expect(stock.phase(at('2026-07-01T13:29:00Z'))).toBe('pre');
  });
  it('of a future over the weekend', () => {
    expect(future.phase(at('2026-12-18T21:59:00Z'))).toBe('post');
    expect(future.phase(at('2026-12-18T22:00:00Z'))).toBe('closed');
    expect(future.phase(at('2026-12-20T22:59:00Z'))).toBe('closed');
    // Sunday evening belongs to Monday.
    expect(future.phase(at('2026-12-20T23:00:00Z'))).toBe('pre');
  });
  it('of a coin, and of a market nobody knows the hours of', () => {
    expect(coin.phase(at('2026-12-20T03:00:00Z'))).toBe('regular');
    expect(unknown.phase(at('2026-12-20T03:00:00Z'))).toBe('regular');
  });
});

describe('end of a bar', () => {
  it('is cut at the close', () => {
    expect(iso(barEnd(stock, at('2026-12-22T14:30Z'), '2h'))).toBe('2026-12-22T16:30');
    expect(iso(barEnd(stock, at('2026-12-22T20:30Z'), '2h'))).toBe('2026-12-22T21:00');
    expect(iso(barEnd(stock, at('2026-12-24T17:30Z'), '1h'))).toBe('2026-12-24T18:00');
  });
  it('goes on into late trading only with extended hours', () => {
    expect(iso(barEnd(stock, at('2026-12-22T20:30Z'), '1h', 'eth'))).toBe('2026-12-22T21:30');
    expect(barEnd(stock, at('2026-12-22T21:30Z'), '1h', 'rth')).toBeNull();
    expect(iso(barEnd(stock, at('2026-12-23T00:30Z'), '1h', 'eth'))).toBe('2026-12-23T01:00');
  });
  it('of days, weeks and months is their last close', () => {
    expect(iso(barEnd(stock, at('2026-12-22T14:30Z'), '1D'))).toBe('2026-12-22T21:00');
    expect(iso(barEnd(stock, at('2026-12-24T14:30Z'), '1D'))).toBe('2026-12-24T18:00');
    // Friday is Christmas, Thursday a short day.
    expect(iso(barEnd(stock, at('2026-12-21T14:30Z'), '1W'))).toBe('2026-12-24T18:00');
    expect(iso(barEnd(stock, at('2026-12-01T14:30Z'), '1M'))).toBe('2026-12-31T21:00');
    // Three trading days from Wednesday: 23, 24, 28.
    expect(iso(barEnd(stock, at('2026-12-23T14:30Z'), '3D'))).toBe('2026-12-28T21:00');
    expect(iso(barEnd(coin, at('2026-12-19T00:00Z'), '1D'))).toBe('2026-12-20T00:00');
  });
  it('of a future that opened on Sunday evening is on Monday', () => {
    expect(iso(barEnd(future, at('2026-12-20T23:00Z'), '1D', 'eth'))).toBe('2026-12-21T21:00');
    expect(iso(barEnd(future, at('2026-12-21T21:30Z'), '1h', 'eth'))).toBe('2026-12-21T22:00');
  });
  it('without known hours is just later', () => {
    expect(iso(barEnd(unknown, at('2026-12-19T00:00Z'), '1h'))).toBe('2026-12-19T01:00');
  });
  it('is written as a countdown', () => {
    expect(countdownText(1000, 701)).toBe('04:59');
    expect(countdownText(10_000, 6101)).toBe('1:04:59');
    expect(countdownText(183_600, 0)).toBe('2d 03h');
    expect(countdownText(1000, 1000)).toBeNull();
    expect(countdownText(null, 5)).toBeNull();
  });
});
