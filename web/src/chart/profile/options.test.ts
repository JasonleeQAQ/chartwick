import { describe, expect, it } from 'vitest';
import { drawProfile, type ProfileStyle } from './draw';
import { computeProfile } from './engine';
import { readClock, rowsFrom, volumeDefaults } from './options';
import { autoPeriod, blockInterval, inHours } from './periods';
import type { Calendar } from './sessions';

describe('profile options', () => {
  it('reads times of day and keeps the old one for nonsense', () => {
    expect([readClock('09:30', 0), readClock('930', 0), readClock('24:00', 0)]).toEqual([570, 570, 1440]);
    expect([readClock('9:75', 7), readClock('', 7), readClock('25:00', 7)]).toEqual([7, 7, 7]);
  });
  it('turns the row layout into rows or a row size', () => {
    expect(rowsFrom(volumeDefaults, 0.01)(1, 2)).toEqual({ rows: 24 });
    expect(rowsFrom({ rowLayout: 'ticks', ticks: 100 }, 0.25)(1, 2)).toEqual({ rowSize: 25 });
    // 60 / 30 = 2
    expect(rowsFrom({ rowLayout: 'auto' }, 0.25)(100, 160)).toEqual({ rowSize: 2 });
  });
});

describe('periods', () => {
  const ny: Calendar = { zone: 'America/New_York', early: 0 };
  const at = (s: string): number => Date.parse(s) / 1000;
  const h = (hours: 'all' | 'regular' | 'pre' | 'post' | 'custom', start = 0, end = 0) => ({ hours, start, end });
  it('knows the parts of a day in New York, in summer and winter', () => {
    // 09:29 and 09:30 New York
    expect(inHours(at('2026-07-13T13:29:00Z'), ny, h('pre'))).toBe(true);
    expect(inHours(at('2026-07-13T13:30:00Z'), ny, h('regular'))).toBe(true);
    expect(inHours(at('2026-01-13T14:29:00Z'), ny, h('regular'))).toBe(false);
    expect(inHours(at('2026-01-13T21:00:00Z'), ny, h('post'))).toBe(true);
    expect(inHours(at('2026-01-13T21:00:00Z'), ny, h('regular'))).toBe(false);
  });
  it('takes own hours over midnight', () => {
    const night = h('custom', 22 * 60, 2 * 60);
    const utc: Calendar = { zone: 'UTC', early: 0 };
    expect([21, 22, 23].map((n) => inHours(at(`2026-01-13T${n}:00:00Z`), utc, night))).toEqual([false, true, true]);
    expect(['01', '02'].map((n) => inHours(at(`2026-01-13T${n}:00:00Z`), utc, night))).toEqual([true, false]);
  });
  it('chooses a period and the bars for time blocks', () => {
    expect(['5m', '4h', '1D', '1W'].map(autoPeriod)).toEqual(['day', 'day', 'month', 'year']);
    expect([blockInterval(30, '1h'), blockInterval(45, '1h'), blockInterval(10, '1h'), blockInterval(30, '10m')]).toEqual(['30m', '15m', '5m', '10m']);
  });
});

describe('drawing a profile', () => {
  const run = (style: Partial<ProfileStyle>, side: 'left' | 'right' = 'left', part?: 'rows' | 'lines') => {
    const rects: Array<[string, ...number[]]> = [];
    const lines: number[][] = [];
    const ctx = {
      fillStyle: '',
      fillRect: (...a: number[]) => rects.push([ctx.fillStyle, ...a]),
      setLineDash: () => undefined,
      beginPath: () => undefined,
      moveTo: (x: number, y: number) => lines.push([x, y]),
      lineTo: (x: number, y: number) => lines.at(-1)?.push(x, y),
      stroke: () => undefined,
    };
    const bar = (time: number, low: number, up: boolean, volume: number) => ({ time, low, high: low + 1, open: up ? low : low + 1, close: up ? low + 1 : low, volume });
    const p = computeProfile([bar(0, 0, true, 30), bar(1, 0, false, 10), bar(2, 1, true, 20)], { rowSize: 1, valueArea: 50 });
    if (!p) throw new Error('no profile');
    const level = { show: true, color: 'L', width: 1, style: 'solid' };
    drawProfile(
      ctx as unknown as CanvasRenderingContext2D,
      p,
      { left: 100, right: 140, side, y: (v) => 20 - v * 10, height: 100, hpr: 1, vpr: 1 },
      { mode: 'updown', up: 'u', down: 'd', upOut: 'uo', downOut: 'do', color: 'c', colorOut: 'co', poc: level, vah: level, val: { ...level, show: false }, numbers: false, textColor: 't', ...style },
      part,
    );
    return { rects, lines };
  };
  it('fills the width with the fullest row, from the chosen edge', () => {
    // Row 0 has 40 = full width; row 1 has 20 and lies outside the value area. Rows of 10 px leave a gap of 1.
    expect(run({}).rects).toEqual([['u', 100, 10, 30, 9], ['d', 130, 10, 10, 9], ['uo', 100, 0, 20, 9]]);
    expect(run({}, 'right').rects).toEqual([['u', 110, 10, 30, 9], ['d', 100, 10, 10, 9], ['uo', 120, 0, 20, 9]]);
    expect(run({ mode: 'total' }).rects).toEqual([['c', 100, 10, 40, 9], ['co', 100, 0, 20, 9]]);
    expect(run({ mode: 'delta' }).rects).toEqual([['u', 100, 10, 20, 9], ['uo', 100, 0, 20, 9]]);
  });
  it('draws rows and lines apart when asked to', () => {
    expect(run({}, 'left', 'lines').rects).toEqual([]);
    expect(run({}, 'left', 'rows').lines).toEqual([]);
    // Value area high at price 1, point of control at 0.5
    expect(run({}).lines).toEqual([[100, 10.5, 140, 10.5], [100, 15.5, 140, 15.5]]);
  });
});
