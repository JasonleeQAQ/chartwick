import { describe, expect, it } from 'vitest';
import type { Bar, SymbolInfo } from '../net/types';
import { ChartData } from './data';
import { beyond, Openings } from './openings';
import { TimeMap } from './timemap';

const DAY = 86_400;
const utc = (s: string): number => Date.parse(s) / 1000;
const bar = (time: number): Bar => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });

/** The New York exchange in 2026 as it published it, typed in here so that nothing is checked against itself. */
const CLOSED = ['01-01', '01-19', '02-16', '04-03', '05-25', '06-19', '07-03', '09-07', '11-26', '12-25'];
const SHORT = ['11-27', '12-24'];
const inYork = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
function york(sec: number): { wd: string; date: string; min: number } {
  const p = Object.fromEntries(inYork.formatToParts(sec * 1000).map((x) => [x.type, x.value]));
  return { wd: p.weekday, date: `${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
/** Every opening between two times, found by walking the clock in quarters of an hour. */
function walk(from: string, to: string, opens: (at: ReturnType<typeof york>, sec: number) => boolean, step = 900): number[] {
  const out: number[] = [];
  for (let t = utc(from); t < utc(to); t += step) if (opens(york(t), t)) out.push(t);
  return out;
}
const trades = ({ wd, date }: { wd: string; date: string }): boolean => wd !== 'Sat' && wd !== 'Sun' && !CLOSED.includes(date);
const stock = {
  symbol: 'US:AAPL', kind: 'stock', timezone: 'America/New_York', defaultSession: 'rth',
  hours: { regular: [['09:30', '16:00']], extended: [['04:00', '09:30'], ['16:00', '20:00']], weekend: false, allDay: false },
} as unknown as SymbolInfo;
const future = { symbol: 'CME:ES', kind: 'future', timezone: 'America/New_York', defaultSession: 'eth', hours: { regular: [['09:30', '16:15']], extended: [['18:00', '17:00']], weekend: false, allDay: false } } as unknown as SymbolInfo;
const coin = { symbol: 'BTCUSD', kind: 'crypto', timezone: 'UTC', defaultSession: 'eth', hours: { regular: [], extended: [], weekend: true, allDay: true } } as unknown as SymbolInfo;

/** Only the bars from i to k are loaded; every other must be found where it will be. */
function check(info: SymbolInfo, tf: string, times: number[], i: number, k: number, session?: 'eth'): void {
  const data = new ChartData();
  data.setAll(times.slice(i, k + 1).map(bar), { more: true });
  const openings = Openings.of(info, tf, session, times[k]);
  const map = new TimeMap(data, { scale: () => null }, () => 60);
  map.beyond = beyond(() => openings);
  const wrong = times.flatMap((t, n) => {
    const [at, back] = [map.timeToLogical(t) ?? NaN, map.logicalToTime(n - i)];
    return Math.abs(at - (n - i)) < 1e-6 && back === t ? [] : [`${new Date(t * 1000).toISOString()}: ${at} for ${n - i}, back ${back === null ? '' : new Date(back * 1000).toISOString()}`];
  });
  expect(wrong.slice(0, 5)).toEqual([]);
}

describe('bars that are not loaded', () => {
  it('open on trading days in trading hours, over holidays, short days and changes of the clocks', () => {
    const regular = walk('2026-01-02T00:00Z', '2026-12-31T00:00Z', (a) => trades(a) && a.min >= 570 && a.min < (SHORT.includes(a.date) ? 780 : 960));
    expect(regular.length).toBe(248 * 26 + 2 * 14);
    check(stock, '15m', regular, 3000, 3300);
    // The first quarter of each hour that begins at half past.
    check(stock, '1h', regular.filter((t) => (york(t).min - 570) % 60 === 0), 700, 800);
    check(stock, '4h', regular.filter((t) => (york(t).min - 570) % 240 === 0), 200, 260);
    check(stock, '1D', regular.filter((t) => york(t).min === 570), 100, 130);
    const days = regular.filter((t) => york(t).min === 570);
    check(stock, '3D', days.filter((_, n) => n % 3 === 0), 40, 50);
  });

  it('open before and after the regular hours too when those are shown', () => {
    const all = walk('2026-03-02T00:00Z', '2026-07-31T00:00Z', (a) => trades(a) && a.min >= 240 && a.min < 1200);
    check(stock, '15m', all, 2000, 2500, 'eth');
    check(stock, '2h', all.filter((t) => (york(t).min - 240) % 120 === 0), 200, 260, 'eth');
  });

  it('open in the night of a future, that of Sunday too', () => {
    // From 18:00 on the evening before; an hour of rest each day.
    const all = walk('2026-02-02T23:00Z', '2026-06-20T00:00Z', ({ wd, min }) => (min >= 1080 ? !['Fri', 'Sat'].includes(wd) : min < 1020 && !['Sat', 'Sun'].includes(wd)));
    check(future, '15m', all, 4000, 4500);
    check(future, '1h', all.filter((t) => t % 3600 === 0), 1000, 1200);
  });

  it('are days, weeks and months whatever time of day a source writes on them', () => {
    const days = walk('2026-01-02T00:00Z', '2026-12-31T00:00Z', (a, t) => trades(york(t + 12 * 3600)) && t % DAY === 0);
    check(stock, '1D', days, 100, 130);
    const local = walk('2026-01-02T00:00Z', '2026-12-31T00:00Z', (a) => trades(a) && a.min === 0);
    check(stock, '1D', local, 100, 130);
    const opens = walk('2026-01-02T00:00Z', '2026-12-31T00:00Z', (a) => trades(a) && a.min === 570);
    const week = (t: number): number => Math.floor((t / DAY + 3) / 7);
    // The year begins in the middle of a week.
    check(stock, '1W', opens.filter((t, n) => n > 0 && week(t) !== week(opens[n - 1])), 20, 30);
    check(stock, '1M', opens.filter((t, n) => n === 0 || york(t).date.slice(0, 2) !== york(opens[n - 1]).date.slice(0, 2)), 4, 7);
    check(coin, '1D', Array.from({ length: 400 }, (_, n) => utc('2026-01-01T00:00Z') + n * DAY), 100, 120);
    check(coin, '1M', Array.from({ length: 48 }, (_, n) => Date.UTC(2024, n, 1) / 1000), 20, 30);
  });

  it('take a night, a weekend and what is between two bars as part of the bar before', () => {
    const openings = Openings.of(stock, '1h', undefined, utc('2026-12-18T20:30Z')); // Friday, 15:30
    const from = (t: string): number => Math.floor(openings?.from(utc('2026-12-18T20:30Z'), utc(t)) ?? NaN);
    expect(from('2026-12-19T12:00Z')).toBe(0);
    expect(from('2026-12-21T14:29Z')).toBe(0);
    expect(from('2026-12-21T14:30Z')).toBe(1);
    expect(from('2026-12-21T15:29Z')).toBe(1);
    // Seven hours a day; Christmas Eve has four, the day after none.
    expect(from('2026-12-28T14:30Z')).toBe(1 + 3 * 7 + 4);
  });

  it('follow at their usual distance where nothing is known, and are not looked for in all eternity', () => {
    expect(Openings.of(null, '1h', undefined, 0)).toBeNull();
    expect(Openings.of(coin, '1h', undefined, 0)).toBeNull();
    const openings = Openings.of(stock, '1D', undefined, utc('2026-12-18T14:30Z'));
    expect(openings?.from(utc('2026-12-18T14:30Z'), 9e11)).toBeNull();
  });
});
