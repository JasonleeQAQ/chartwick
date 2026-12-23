import { describe, expect, it } from 'vitest';
import { grain, openFor, ownSessions, readSessions, runsOf, type Hours } from './day-sessions';

const at = (iso: string): number => Date.parse(iso) / 1000;
const london: Hours = { start: 480, end: 990, zone: 'Europe/London' };
const newYork: Hours = { start: 570, end: 960, zone: 'America/New_York' };
const night: Hours = { start: 1320, end: 120, zone: 'UTC' };
const day = (sec: number): number => Math.floor(sec / 86_400);

describe('sessions of one’s own', () => {
  it('reads what is stored, whatever it is', () => {
    expect(readSessions(null)).toEqual([]);
    expect(readSessions([null, { start: 'x' }, { start: '09:00', end: '10:00', zone: 'Nowhere/City', color: 'red' }])).toEqual([
      { name: '', start: '09:00', end: '10:00', zone: 'exchange', color: '#5b7fff', on: true },
    ]);
    expect(readSessions(Array.from({ length: 9 }, () => ({ start: '1:00', end: '2:00' })))).toHaveLength(5);
  });

  it('leaves out those switched off, and keeps the place of the others', () => {
    const l = ownSessions([{ start: '08:00', end: '09:00', on: false }, { name: 'B', start: '10:00', end: '11:00', zone: 'exchange' }], 'Asia/Tokyo');
    expect(l).toMatchObject([{ index: 1, name: 'B', start: 600, end: 660, zone: 'Asia/Tokyo' }]);
  });

  it('knows for how long one has been open, in summer time and over midnight', () => {
    expect(openFor(at('2026-01-15T14:30:00Z'), newYork)).toBe(0);
    expect(openFor(at('2026-07-15T13:30:00Z'), newYork)).toBe(0);
    expect(openFor(at('2026-07-15T20:00:00Z'), newYork)).toBe(-1);
    expect(openFor(at('2026-07-15T23:00:00Z'), night)).toBe(3600);
    expect(openFor(at('2026-07-16T01:30:00Z'), night)).toBe(3.5 * 3600);
    expect(openFor(at('2026-07-16T02:00:00Z'), night)).toBe(-1);
  });

  const bars = Array.from({ length: 48 }, (_, i) => ({ time: at('2026-01-15T00:00:00Z') + i * 1800 }));

  it('gives each session all of its bars, or each bar to the one that opened last', () => {
    const apart = runsOf(bars, [london, newYork], day, false);
    expect(apart.map((r) => [r.part, r.bars.length])).toEqual([
      [0, 17],
      [1, 13],
    ]);
    const one = runsOf(bars, [london, newYork], day, true);
    // New York opens at 14:30 and closes at 21:00, London's last hours are its own then.
    expect(one.map((r) => [r.part, r.bars.length])).toEqual([
      [0, 13],
      [1, 13],
    ]);
  });

  it('counts a night to the day it began in', () => {
    const runs = runsOf(bars, [night], day, false);
    expect(runs.map((r) => [r.key - day(bars[0].time), r.bars.length])).toEqual([
      [-1, 4],
      [0, 4],
    ]);
  });

  it('asks for bars that end where sessions do', () => {
    const now = at('2026-01-15T00:00:00Z');
    expect(grain([london, newYork], 30, now)).toBe(30);
    expect(grain([{ ...london, end: 995 }], 30, now)).toBe(5);
    expect(grain([{ start: 555, end: 930, zone: 'Asia/Kolkata' }], 60, now)).toBe(15);
  });
});
