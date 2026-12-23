import { describe, expect, it } from 'vitest';
import { describe as rowsOf, noteOf } from './corporate';
import { dateStart, groupMarks, joinMarks, placeAt, placeOf, startOf } from './marks';
import type { ChartEvent } from './source';

const NY = 'America/New_York';
const at = (iso: string): number => Date.parse(iso) / 1000;

describe('place of an event', () => {
  // Mon 14 to Fri 18 December and Mon 21, daily bars at the opening
  const days = ['14', '15', '16', '18', '21'].map((d) => at(`2026-12-${d}T14:30Z`));
  const on = (date: string): number | null => placeOf(days, dateStart(date, NY), '1D');
  it('is the bar of its day, or the next one after a day without trading', () => {
    expect(on('2026-12-15')).toBe(1);
    expect(on('2026-12-17')).toBe(3);
    expect(on('2026-12-19')).toBe(4);
  });
  it('goes on after the last bar without weekends', () => {
    expect(on('2026-12-22')).toBe(5);
    expect(on('2026-12-28')).toBe(9);
  });
  it('is nowhere before the first bar', () => {
    expect(on('2026-12-01')).toBeNull();
    expect(on('nonsense')).toBeNull();
    expect(placeOf([], 5, '1D')).toBeNull();
  });
  it('within a day is its first bar, and not in the future', () => {
    const hours = ['18T14:30', '18T15:30', '21T14:30', '21T15:30'].map((d) => at(`2026-12-${d}Z`));
    expect(placeOf(hours, dateStart('2026-12-21', NY), '1h')).toBe(2);
    expect(placeOf(hours, dateStart('2026-12-22', NY), '1h')).toBeNull();
  });
  it('of a roll is the evening its day begins', () => {
    const roll = { kind: 'roll', date: '2026-12-15' };
    const hours = ['14T21:00', '14T23:00', '15T05:00'].map((d) => at(`2026-12-${d}Z`)); // 16:00, 18:00 and 0:00 in New York
    expect(placeOf(hours, startOf(roll, NY, '1h'), '1h')).toBe(1);
    expect(placeOf(days, startOf(roll, NY, '1D'), '1D')).toBe(1);
  });
  it('for weeks is the week that holds it', () => {
    const weeks = ['07', '14', '21'].map((d) => at(`2026-12-${d}T05:00Z`));
    expect(placeOf(weeks, dateStart('2026-12-17', NY), '1W')).toBe(1);
    expect(placeOf(weeks, dateStart('2026-12-24', NY), '1W')).toBe(2);
    expect(placeOf(weeks, dateStart('2026-12-14', NY), '1W')).toBe(1);
  });
});

it('events of one bar are one stack', () => {
  const e = (id: string, date: string): ChartEvent => ({ id, date, kind: 'earnings', letter: 'E', color: '', title: '', rows: [] });
  const marks = groupMarks([e('b', '2'), e('a', '1'), e('c', '2'), e('d', 'x')], (x) => (x.date === 'x' ? null : Number(x.date)));
  expect(marks.map((m) => [m.at, m.events.map((x) => x.id)])).toEqual([[1, ['a']], [2, ['b', 'c']]]);
});

it('the popup leaves out what the source does not say', () => {
  expect(rowsOf({ kind: 'earnings', date: '', forecast: 2.94, expected: true })).toHaveLength(1);
  expect(rowsOf({ kind: 'dividend', date: '', amount: 0.27, currency: 'USD', paid: '2026-11-16' }).map((r) => r.text)).toEqual(['0.27 USD', '2026-11-16']);
});

it('a roll names both contracts and what lies between them', () => {
  const e = { kind: 'roll', date: '2026-12-14', from: 'NQZ2026', to: 'NQH2027', gap: 272.5 } as const;
  expect(rowsOf(e).map((r) => r.text)).toEqual(['NQZ2026', 'NQH2027', '+272.5']);
  expect(noteOf(e)).toMatch(/next month/);
});

describe('an event from a source that knows less', () => {
  it('says so, and shows only what was filed', () => {
    const e = { kind: 'earnings', date: '2026-11-02', period: 'Sep 2026', yearEps: 8.98, source: 'SEC' } as const;
    expect(rowsOf(e).map((r) => r.text)).toEqual(['Sep 2026', '8.98']);
    expect(noteOf(e)).toMatch(/no estimates/);
    expect(noteOf({ kind: 'dividend', date: '2026-11-24', source: 'Sina' })).toMatch(/disagree/);
    expect(noteOf({ kind: 'dividend', date: '2026-11-24', amount: 1 })).toBeUndefined();
  });
});

describe('what happens at a minute', () => {
  const HOUR = 3600;
  // Two sessions of three hours with a night between
  const times = [0, HOUR, 2 * HOUR, 20 * HOUR, 21 * HOUR, 22 * HOUR];
  it('stands on the bar it falls into, after a night on the next one', () => {
    expect(placeAt(times, HOUR + 1800, '1h')).toBe(1);
    expect(placeAt(times, 10 * HOUR, '1h')).toBe(3);
    expect(placeAt(times, 20 * HOUR, '1h')).toBe(3);
  });
  it('counts on behind the last bar and is nowhere before the first', () => {
    expect(placeAt(times, 25 * HOUR + 60, '1h')).toBe(8);
    expect(placeAt(times, -1, '1h')).toBeNull();
    expect(placeAt([], 5, '1h')).toBeNull();
  });
  it('joins a kind on a bar where its source says how', () => {
    const e = (id: string, kind: string): ChartEvent => ({ id, kind, date: '2026-12-16', letter: 'x', color: '', title: id, rows: [] });
    const marks = [{ at: 1, events: [e('a', 'news'), e('d', 'dividend'), e('b', 'news')] }];
    const joined = joinMarks(marks, (kind) => (kind === 'news' ? (l) => ({ ...l[0], title: String(l.length) }) : undefined));
    expect(joined[0].events.map((x) => [x.id, x.title])).toEqual([['a', '2'], ['d', 'd']]);
  });
});
