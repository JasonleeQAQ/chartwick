import { describe, expect, it } from 'vitest';
import type { Bar } from '../net/types';
import { ChartData, averageTrueRange, type DataChange } from './data';
import { TimeMap } from './timemap';
import { heikinAshi } from './transforms/heikin-ashi';
import { renko } from './transforms/renko';

const bar = (time: number, close: number, open = close): Bar => ({
  time,
  open,
  close,
  high: Math.max(open, close) + 1,
  low: Math.min(open, close) - 1,
  volume: 10,
});
const day = 86_400;
const bars = (from: number, n: number, step = 60): Bar[] =>
  Array.from({ length: n }, (_, i) => bar(from + i * step, 100 + i));

function watch(d: ChartData): DataChange[] {
  const seen: DataChange[] = [];
  d.events.on('change', (c) => seen.push(c));
  return seen;
}

describe('ChartData', () => {
  it('sorts, drops duplicates and merges older pages', () => {
    const d = new ChartData();
    const seen = watch(d);
    d.setAll([bar(180, 3), bar(120, 2), bar(180, 4)], { more: true });
    expect(d.bars.map((b) => [b.time, b.close])).toEqual([
      [120, 2],
      [180, 4],
    ]);
    expect(d.prepend([bar(60, 1), bar(120, 99)], false)).toBe(1);
    expect(d.bars.map((b) => b.close)).toEqual([1, 2, 4]);
    expect(d.more).toBe(false);
    expect(seen.at(-1)).toEqual({ reason: 'older', from: 0, prepended: 1 });
    expect(d.prepend([bar(60, 1)], false)).toBe(0);
  });

  it('lets the oldest go, and says by how much the others moved', () => {
    const d = new ChartData();
    const all = bars(60, 50);
    d.setAll(all, { more: false });
    const seen = watch(d);
    d.trim(20);
    expect([d.length, d.bars[0].time, d.axis.length, d.more]).toEqual([30, 21 * 60, 30, true]);
    // One of two bars
    d.setTransform((src) => src.filter((_, i) => i % 2 === 0).map((b) => ({ ...b, srcFrom: b.time, srcTo: b.time + 60 })));
    d.trim(10);
    expect(seen.filter((c) => c.reason === 'older').map((c) => c.prepended)).toEqual([-20, -5]);
    expect(d.prepend(all.slice(0, 30), false)).toBe(15);
  });

  it('applies live bars to the tail only and ignores stale ones', () => {
    const d = new ChartData();
    d.setAll(bars(0, 5), { more: false });
    const seen = watch(d);
    expect(d.applyLive(bar(240, 50))).toBe(true);
    expect(seen.at(-1)).toEqual({ reason: 'live', from: 4, prepended: 0 });
    expect(d.applyLive(bar(300, 51))).toBe(true);
    expect(seen.at(-1)).toEqual({ reason: 'live', from: 5, prepended: 0 });
    expect(d.indexOfAxis(300)).toBe(5);
    expect(d.applyLive(bar(240, 1))).toBe(false);
    d.applyLive(bar(300, 51));
    expect(seen).toHaveLength(2);
  });

  it('ignores live bars in a window of the past until it has caught up', () => {
    const d = new ChartData();
    d.setAll(bars(0, 3), { more: true, hasNewer: true });
    expect(d.applyLive(bar(6000, 1))).toBe(false);
    d.append(bars(120, 3), false);
    expect(d.bars.map((b) => b.time)).toEqual([0, 60, 120, 180, 240]);
    expect(d.applyLive(bar(300, 1))).toBe(true);
  });

  it('has nothing from the cut-off on, whatever comes in', () => {
    const d = new ChartData();
    d.setAll(bars(0, 5), { more: false, hasNewer: true });
    const seen = watch(d);
    d.setCutoff(180);
    expect(d.length).toBe(3);
    expect(d.allSourceBars()).toHaveLength(3);
    expect(d.hasNewer).toBe(false);
    expect(seen).toEqual([{ reason: 'replay', from: 3, prepended: 0 }]);
    expect(d.applyLive(bar(300, 7))).toBe(false);
    d.setCutoff(240);
    expect(d.length).toBe(3);
    expect(d.applyLive(bar(180, 7))).toBe(true);
    expect(d.length).toBe(4);
    d.setCutoff(null);
    expect(d.applyLive(bar(300, 7))).toBe(true);
  });

  it('keeps axis times ascending when the clock goes back', () => {
    const d = new ChartData();
    d.setShift((sec) => (sec >= 180 ? -3600 : 0));
    d.setAll(bars(0, 5), { more: false });
    expect(d.axis).toEqual([0, 60, 120, 121, 122]);
    expect(d.indexOfAxis(121)).toBe(3);
  });
});

describe('transforms', () => {
  it('averages bars the Heikin Ashi way', () => {
    const src: Bar[] = [
      { time: 1, open: 10, high: 14, low: 8, close: 12, volume: 1 },
      { time: 2, open: 12, high: 16, low: 11, close: 15, volume: 1 },
    ];
    const ha = heikinAshi(src, { tickSize: 0.01, atr: () => 1, fresh: true, session: () => 0 });
    expect(ha[0]).toMatchObject({ open: 11, close: 11, high: 14, low: 8 });
    expect(ha[1]).toMatchObject({ open: 11, close: 13.5, high: 16, low: 11 });
  });

  it('makes several Renko bricks from one bar, with unique ascending times', () => {
    const d = new ChartData();
    d.setTickSize(1);
    d.setTransform(renko({ method: 'fixed', size: 10, length: 14, percent: 1, source: 'close', wicks: false, projection: false }));
    d.setAll([bar(1000, 100), bar(1060, 135), bar(1120, 131), bar(1180, 104), bar(1240, 108)], {
      more: false,
    });
    expect(d.bars.map((b) => [b.time, b.open, b.close])).toEqual([
      [1000, 100, 110],
      [1060, 110, 120],
      [1061, 120, 130],
      [1062, 120, 110],
    ]);
    expect(d.bars[3]).toMatchObject({ srcFrom: 1060, srcTo: 1240 });
    expect(d.indexOfSource(1060)).toBe(3);
    expect(d.indexOfSource(1300)).toBeUndefined();
    const seen = watch(d);
    d.applyLive(bar(1240, 105));
    expect(seen).toHaveLength(0);
    d.applyLive(bar(1240, 99));
    // The brick before no longer stands for the newest bar.
    expect(seen).toEqual([{ reason: 'live', from: 3, prepended: 0 }]);
    d.applyLive(bar(1240, 105));
    expect(d.length).toBe(4);
  });

  it('measures the true range', () => {
    expect(averageTrueRange([bar(1, 10), bar(2, 20)], 1)).toBe(11);
  });
});

describe('TimeMap', () => {
  const make = (src: Bar[]): TimeMap => {
    const d = new ChartData();
    d.setAll(src, { more: false });
    return new TimeMap(d, { scale: () => ({ x0: 5, spacing: 10 }) }, () => 60);
  };

  it('interpolates between bars and goes on after the last', () => {
    const m = make([bar(0, 1), bar(60, 1), bar(120, 1), bar(6000, 1)]);
    expect(m.timeToLogical(60)).toBe(1);
    expect(m.timeToLogical(90)).toBe(1.5);
    expect(m.logicalToTime(1.5)).toBe(90);
    expect(m.timeToLogical(6000 + 120)).toBe(5);
    expect(m.logicalToTime(5)).toBe(6120);
    expect(m.timeToLogical(-60)).toBe(-1);
    expect(m.timeToX(90)).toBe(20);
    expect(m.xToTime(20)).toBe(90);
    expect(m.snapX(22)).toEqual({ logical: 2, time: 120 });
    expect(m.snapX(57)).toEqual({ logical: 5, time: 6120 });
  });

  it('is not fooled by weekends', () => {
    const src = [0, 1, 2, 3, 4, 7, 8, 9, 10, 11].map((d) => bar(d * day, 1));
    expect(make(src).spacing()).toBe(day);
  });

  it('answers nothing without bars and uses the nominal length with one', () => {
    expect(make([]).timeToLogical(5)).toBeNull();
    expect(make([bar(0, 1)]).timeToLogical(120)).toBe(2);
  });
});
