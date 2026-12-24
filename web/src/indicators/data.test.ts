import { describe, expect, it } from 'vitest';
import type { IndicatorRunResult, PlotResult, WSIndicatorUpdateMsg } from '../net/types';
import { mergeIndicatorUpdate, plotValues, type Placement } from './data';
import { plotPoints } from './plot-points';

/** Display bars that are the source bars, spaced by their last distance after the end. */
const plain = (times: number[]): Placement => ({
  length: times.length,
  axis: (i) => times[i] ?? times[times.length - 1] + (i - times.length + 1) * (times[1] - times[0]),
  source: (i) => times[i],
});

function makeBaseResult(): IndicatorRunResult {
  return {
    id: 'lib:supertrend',
    title: 'Supertrend',
    short: 'Supertrend',
    pane: 'overlay',
    precision: 2,
    format: 'price',
    symbol: 'TVC:SPX',
    tf: '5m',
    t: [1000, 1300, 1600],
    inputs: [],
    plots: [
      {
        index: 0,
        title: 'Up Trend',
        style: 'linebr',
        color: '#4caf50',
        width: 2,
        values: [100, 102, null],
      },
      {
        index: 1,
        title: 'Down Trend',
        style: 'linebr',
        color: '#f44336',
        width: 2,
        values: [null, null, 108],
      },
      {
        index: 2,
        title: '',
        style: 'circles',
        color: '#888888',
        width: 1,
        hidden: true,
        noStatus: true,
        values: [101, 103, 105],
      },
    ],
    cached: false,
    computeMs: 1.1,
  };
}

describe('plotPoints', () => {
  it('emits whitespace points for null gaps and dynamic per-point colors', () => {
    const plot: PlotResult = {
      index: 0,
      title: 'Test',
      style: 'linebr',
      color: '#4caf50',
      width: 2,
      values: [10, null, 12],
      colors: ['#00ff00', null, '#ff0000'],
    };
    const pts = plotPoints([100, 200, 300], plot, false, plain([100, 200, 300]));
    expect(pts).toEqual([
      { time: 100, value: 10, color: '#00ff00' },
      { time: 200 },
      { time: 300, value: 12, color: '#ff0000' },
    ]);
  });

  it('applies positive plot offset', () => {
    const plot: PlotResult = {
      index: 0,
      title: 'Shifted',
      style: 'line',
      color: '#2962ff',
      width: 1,
      offset: 2,
      values: [50, 51, 52],
    };
    const t = [1000, 1060, 1120];
    expect(plotPoints(t, plot, false, plain(t))).toEqual([
      { time: 1000 },
      { time: 1060 },
      { time: 1120, value: 50 },
      { time: 1180, value: 51 },
      { time: 1240, value: 52 },
    ]);
  });

  it('takes the value of the last source bar in each display bar and leaves unknown bars out', () => {
    const plot: PlotResult = {
      index: 0,
      title: '',
      style: 'histogram',
      color: '#111111',
      width: 1,
      values: [1, 2, 3, 4],
    };
    // Bricks: one from bars 10-20, two from bar 30; the bar at 50 has no value yet.
    const bricks: Placement = {
      length: 4,
      axis: (i) => [10, 30, 31, 50][i],
      source: (i) => [20, 30, 30, 50][i],
    };
    expect(plotPoints([10, 20, 30, 40], plot, true, bricks)).toEqual([
      { time: 10, value: 2, color: '#111111' },
      { time: 30, value: 3, color: '#111111' },
      { time: 31, value: 3, color: '#111111' },
    ]);
    expect(plotPoints([10, 20, 30, 40], plot, true, bricks, 2)).toHaveLength(1);
  });
});

describe('mergeIndicatorUpdate', () => {
  it('merges a tail delta that updates the last bar and appends a new bar', () => {
    const base = makeBaseResult();
    const msg: WSIndicatorUpdateMsg = {
      type: 'indicator_update',
      key: 'ind-1',
      symbol: 'TVC:SPX',
      tf: '5m',
      delta: true,
      t: [1600, 1900],
      plots: [
        { ...base.plots[0], values: [null, 104] },
        { ...base.plots[1], values: [107.5, null] },
        { ...base.plots[2], values: [105.5, 106] },
      ],
    };
    const merged = mergeIndicatorUpdate(base, msg);
    expect(merged.t).toEqual([1000, 1300, 1600, 1900]);
    expect(merged.plots[0].values).toEqual([100, 102, null, 104]);
    expect(merged.plots[1].values).toEqual([null, null, 107.5, null]);
  });
});

describe('mergeIndicatorUpdate, the rarer parts', () => {
  const update = (over: Partial<WSIndicatorUpdateMsg>): WSIndicatorUpdateMsg => ({ type: 'indicator_update', key: 'k', symbol: 'TVC:SPX', tf: '5m', delta: true, t: [1600, 1900], plots: [], ...over });
  const label = { t: 1000, yloc: 'price', text: 'a', style: 'none', size: 'auto' };
  const line = { t1: 1000, y1: 1, t2: 1300, y2: 2, style: 'solid', width: 1 };

  it('ends colour runs at the last bar kept and appends the new ones', () => {
    const base = { ...makeBaseResult(), bgcolors: [{ index: 0, runs: [{ t1: 1000, t2: 1600, c: 'red' }] }] };
    const merged = mergeIndicatorUpdate(base, update({ bgcolors: [{ index: 0, runs: [{ t1: 1900, t2: 1900, c: 'blue' }] }, { index: 1, runs: [{ t1: 1600, t2: 1600, c: 'green' }] }] }));
    expect(merged.bgcolors).toEqual([
      { index: 0, runs: [{ t1: 1000, t2: 1300, c: 'red' }, { t1: 1900, t2: 1900, c: 'blue' }] },
      { index: 1, runs: [{ t1: 1600, t2: 1600, c: 'green' }] },
    ]);
    expect(mergeIndicatorUpdate(base, update({})).bgcolors?.[0].runs).toEqual([{ t1: 1000, t2: 1300, c: 'red' }]);
  });

  it('keeps drawings named in `same` and drops others that are missing', () => {
    const base = { ...makeBaseResult(), labels: [label], lines: [line] };
    const merged = mergeIndicatorUpdate(base, update({ same: ['labels'] }));
    expect(merged.labels).toBe(base.labels);
    expect(merged.lines).toBeUndefined();
  });

  it('keeps a table, and the cells of one, that have not changed', () => {
    const tables = (last: string) => [['x', 'y'], ['x', last]].map((row, i) => ({ position: i ? 'top_left' : 'top_right', cols: 2, rows: 1, cells: row.map((text, col) => ({ col, row: 0, text, hAlign: 'center' as const, vAlign: 'center' as const, size: 'normal' })) }));
    const one = mergeIndicatorUpdate(makeBaseResult(), update({ tables: tables('1') }));
    const two = mergeIndicatorUpdate(one, update({ tables: tables('2') }));
    expect(two.tables?.[0]).toBe(one.tables?.[0]);
    expect(two.tables?.[1].cells[0]).toBe(one.tables?.[1].cells[0]);
    expect(two.tables?.[1].cells[1].text).toBe('2');
  });

  it('replaces the log from the first changed bar on', () => {
    const log = (t: number, msg: string) => ({ t, level: 'info' as const, msg });
    const base = { ...makeBaseResult(), logs: [log(1000, 'a'), log(1600, 'b')] };
    expect(mergeIndicatorUpdate(base, update({ logs: [log(1600, 'c'), log(1900, 'd')] })).logs?.map((l) => l.msg)).toEqual(['a', 'c', 'd']);
  });

  it('gives bars of one colour their colours when a second one comes', () => {
    const base = makeBaseResult();
    const merged = mergeIndicatorUpdate(base, update({ plots: [{ ...base.plots[0], values: [1, 2], colors: ['#111', '#222'] }] }));
    expect(merged.plots[0].colors).toEqual(['#4caf50', '#4caf50', '#111', '#222']);
    const back = mergeIndicatorUpdate(merged, update({ t: [1900], plots: [{ ...base.plots[0], values: [3], color: '#333', colors: undefined }] }));
    expect(back.plots[0].colors).toEqual(['#4caf50', '#4caf50', '#111', '#333']);
  });
});

describe('plotValues', () => {
  it('gives candles the format and the precision that are their own', () => {
    const candle = { index: 3, title: 'HA', style: 'candles' as const, o: [1, 2, 3], h: [4, 5, 6], l: [0, 1, 2], c: [2, 3, 4], format: 'volume', precision: 3 };
    const values = plotValues({ ...makeBaseResult(), plots: [], candles: [candle] }, null);
    expect(values.map((v) => [v.title, v.value, v.format, v.precision])).toEqual([
      ['HA O', 3, 'volume', 3],
      ['HA H', 6, 'volume', 3],
      ['HA L', 2, 'volume', 3],
      ['HA C', 4, 'volume', 3],
    ]);
  });

  it('returns visible plots at the requested crosshair time and skips hidden plots', () => {
    const res = makeBaseResult();
    const atMiddle = plotValues(res, 1300);
    expect(atMiddle).toEqual([
      { title: 'Up Trend', value: 102, color: '#4caf50' },
      { title: 'Down Trend', value: null, color: '#f44336' },
    ]);

    const atLatest = plotValues(res, null);
    expect(atLatest).toEqual([
      { title: 'Up Trend', value: null, color: '#4caf50' },
      { title: 'Down Trend', value: 108, color: '#f44336' },
    ]);
  });

  it('leaves out what has no value on any bar, but for the data window and unless nothing else is left', () => {
    const base = makeBaseResult();
    const none = { ...base.plots[0], title: 'Off', values: base.t.map(() => null) };
    const some = { ...base, plots: [none, base.plots[1]] };
    expect(plotValues(some, null).map((v) => v.title)).toEqual(['Down Trend']);
    expect(plotValues(some, null, 'noData').map((v) => v.title)).toEqual(['Off', 'Down Trend']);
    expect(plotValues({ ...base, plots: [none] }, null).map((v) => v.title)).toEqual(['Off']);
  });
});

it('a live update keeps, or renews, what the values are estimated from', () => {
  const base = { ...makeBaseResult(), lower: { tf: '5m', from: 900, volume: true } };
  const msg = (lower?: IndicatorRunResult['lower']): WSIndicatorUpdateMsg => ({ type: 'indicator_update', key: 'k', symbol: 'TVC:SPX', tf: '5m', delta: true, t: [1900], plots: [], lower });
  expect(mergeIndicatorUpdate(base, msg()).lower?.from).toBe(900);
  expect(mergeIndicatorUpdate(base, msg({ tf: '5m', from: 600, volume: true })).lower?.from).toBe(600);
});
