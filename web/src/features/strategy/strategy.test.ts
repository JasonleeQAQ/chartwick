// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { InputSpec } from '../../net/types';
import { breakdown, byTime, histogram, meanHold, streaks } from './analysis-data';
import { reportCsv, reportSheets, toCsv, tradeLine, tradesCsv } from './csv';
import { compact, money, niceTicks, percent, plain } from './format';
import { intervalText } from './notes';
import { sortRuns } from './optimizer';
import { drawdowns, equityPlot } from './overview-data';
import { changedProps, propertySpecs } from './properties';
import { columns, CONFIG, detail, HOUR, START } from './sample.test-data';
import { closedTrades, pickTrades, tradeAt } from './trades';
import type { TrialRow } from './types';
import { firstRow, runsOf, valuesOf, varyOf } from './vary';
import { view } from './view';

const all = (pnl: number[], open = 0) => pnl.map((_, i) => tradeAt(columns(pnl, open), i));
const utc = (sec: number): string => new Date(sec * 1000).toISOString().slice(0, 16);

describe('trades', () => {
  const list = all([5, -3, 0, 8, -1], 1);
  it('reads the columns', () => {
    expect(list[0]).toMatchObject({ no: 1, side: 1, entrySignal: 'A', exitSignal: 'exit', open: false });
    expect(list[4]).toMatchObject({ no: 5, open: true });
    expect(closedTrades(detail([5, -3, 0, 8, -1], 1))).toHaveLength(4);
  });
  it('filters, searches and sorts them', () => {
    const nos = (f: Parameters<typeof pickTrades>[1], q = '', dir: 'asc' | 'desc' = 'desc') => pickTrades(list, f, q, (x) => x.pnl, dir).map((x) => x.no);
    expect(nos('all')).toEqual([4, 1, 3, 5, 2]);
    expect(nos('all', '', 'asc')).toEqual([2, 5, 3, 1, 4]);
    expect(nos('win')).toEqual([4, 1]);
    expect(nos('loss')).toEqual([2]);
    expect(nos('open')).toEqual([5]);
    expect(nos('short')).toEqual([4, 2]);
    expect(nos('all', 'b')).toEqual([4, 2]);
    expect(nos('all', '3')).toEqual([3]);
  });
  it('puts trades without a value last, whichever way it sorts', () => {
    const some = list.map((x) => (x.no === 1 ? { ...x, pnl: null } : x));
    expect(pickTrades(some, 'all', '', (x) => x.pnl, 'asc').at(-1)?.no).toBe(1);
    expect(pickTrades(some, 'all', '', (x) => x.pnl, 'desc').at(-1)?.no).toBe(1);
  });
});

describe('analysis', () => {
  it('splits the profit so that its parts add up', () => {
    const list = all([5, -3, 0, 8]);
    const [total] = breakdown(list, 'total');
    expect(total).toMatchObject({ trades: 4, wins: 2, profit: 13, loss: -3, fee: -2, net: 10 });
    for (const by of ['side', 'signal'] as const) expect(breakdown(list, by).reduce((n, s) => n + s.net, 0)).toBe(10);
    const many = list.concat(Array.from({ length: 30 }, (_, i) => ({ ...list[0], entrySignal: `s${i}`, pnl: i })));
    const rows = breakdown(many, 'signal');
    expect(rows).toHaveLength(12);
    expect(rows.at(-1)?.name).toBe('…');
    expect(rows.reduce((n, s) => n + s.trades, 0)).toBe(34);
  });
  it('counts every trade in one bin, with an edge at zero', () => {
    const values = [-3.2, -0.01, 0, 0.01, 1.99, 2, 7.4];
    const bins = histogram(values);
    expect(bins.reduce((n, b) => n + b.count, 0)).toBe(values.length);
    expect(bins.some((b) => b.from === 0)).toBe(true);
    for (const b of bins) expect(values.filter((v) => v >= b.from && v < b.to).length).toBe(b.count);
    expect(histogram([])).toEqual([]);
    expect(histogram([0, 0])).toEqual([{ from: 0, to: 0, count: 2 }]);
  });
  it('finds streaks; an even trade ends one', () => {
    expect(streaks(all([1, 2, -1, 3, 0, 4])).map((s) => [s.win, s.count, s.pnl])).toEqual([
      [true, 2, 3],
      [false, 1, -1],
      [true, 1, 3],
      [true, 1, 4],
    ]);
  });
  it('sorts trades into hours and weekdays of a zone', () => {
    const list = all([1, -1]);
    const utcHours = byTime(list, 'hour', 'UTC');
    expect([utcHours[0].wins, utcHours[20].losses]).toEqual([1, 1]);
    expect(byTime(list, 'hour', 'Asia/Shanghai')[8].wins).toBe(1);
    expect(byTime(list, 'weekday', 'UTC')[0]).toMatchObject({ wins: 1, losses: 1 });
    expect(byTime(list, 'weekday', 'America/New_York')[6].wins).toBe(1);
    expect(meanHold(list)).toBe(10 * HOUR);
    expect(meanHold([])).toBeNull();
  });
});

describe('equity chart', () => {
  it('measures drawdowns from the highest before', () => {
    expect(drawdowns([100, 120, 90, null, 130], 100, 'money')).toEqual([0, 0, -30, null, 0]);
    expect(drawdowns([100, 120, 90], 100, 'percent')[2]).toBeCloseTo(-25);
    expect(drawdowns([90], 100, 'money')).toEqual([-10]);
  });
  it('has a point for each bar, or for each closed trade', () => {
    const d = detail([5, -3, 8, 1], 1);
    const bars = equityPlot(d, { ...view.get(), axis: 'time', unit: 'money' }, utc);
    expect(bars.data.n).toBe(5);
    expect(bars.at(2)).toEqual({ time: d.series.t[2] });
    const trades = equityPlot(d, { ...view.get(), axis: 'trade', unit: 'percent' }, utc);
    expect(trades.data.n).toBe(3);
    expect(trades.at(1).trade?.no).toBe(2);
    const equity = trades.data.panes[0].series.at(-1);
    expect(Array.from(equity?.y ?? []).map((v) => Number(v?.toFixed(6)))).toEqual([0.5, 0.2, 1]);
    for (let i = 0; i < 3; i++) expect(trades.data.tip(i).rows.length).toBeGreaterThan(2);
  });
});

describe('files', () => {
  it('quotes cells and disarms formulas', () => {
    expect(toCsv([['a,b', 'say "x"', '=1+1', -3, null, NaN]])).toBe('\ufeff"a,b","say ""x""",\'=1+1,-3,,\r\n');
  });
  it('disarms the texts of a script in a trade that is copied', () => {
    const fields = tradeLine({ ...all([5])[0], entrySignal: '=HYPERLINK("x")', exitSignal: 'a\t=1\nb' }).split('\t');
    expect(fields).toHaveLength(tradeLine(all([5])[0]).split('\t').length);
    expect(fields).toContain('\'=HYPERLINK("x")');
    expect(fields).toContain('a =1 b');
  });
  it('writes a line for each trade and as many cells as the head has', () => {
    const lines = tradesCsv(detail([5, -3, 8], 1)).trim().split('\r\n');
    expect(lines).toHaveLength(4);
    for (const l of lines) expect(l.split(',')).toHaveLength(lines[0].split(',').length);
    expect(lines[1]).toContain('2024-01-01 00:00');
  });
  it('has the same in the sheets of one file, numbers as numbers and times as times', () => {
    const sheets = reportSheets(detail([5, -3, 8], 1));
    expect(sheets.map((s) => s.name)).toEqual(['overview', 'performance', 'analysis', 'ratios', 'trades', 'properties'].map((x) => `strategy.tab.${x}`));
    const trades = sheets[4].rows;
    expect(trades).toHaveLength(4);
    for (const r of trades) expect(r).toHaveLength(trades[0].length);
    expect(trades[1]).toContainEqual({ time: Date.UTC(2024, 0, 1) / 1000 });
    expect(typeof trades[1][9]).toBe('number');
    const figures = sheets.slice(1, 4).flatMap((s) => s.rows.map((r) => String(r[0] ?? ''))).filter((n) => n.startsWith('strategy.fig.'));
    expect(figures.length).toBeGreaterThan(40);
  });
  it('writes each figure once', () => {
    const lines = reportCsv(detail([5, -3])).split('\r\n');
    const names = lines.map((l) => l.split(',')[0]).filter((n) => n.startsWith('strategy.fig.'));
    expect(names.length).toBeGreaterThan(40);
    expect(new Set(names).size).toBe(names.length);
    expect(lines.indexOf('strategy.group.drawdowns')).toBeLessThan(lines.findIndex((l) => l.startsWith('strategy.fig.avgDrawdownDays')));
    expect(lines.indexOf('strategy.group.drawdowns')).toBeGreaterThan(lines.findIndex((l) => l.startsWith('strategy.fig.avgRunupDays')));
  });
});

describe('properties', () => {
  it('has a field for each, and keeps only what differs from the script', () => {
    expect(propertySpecs(CONFIG).map((s) => ('key' in s ? s.key : '')).sort()).toEqual(Object.keys(CONFIG).sort());
    expect(changedProps(CONFIG, { ...CONFIG })).toBeUndefined();
    expect(changedProps(CONFIG, { ...CONFIG, slippage: 2, currency: null })).toEqual({ slippage: 2 });
  });
});

describe('optimiser', () => {
  const int = { id: 'len', title: 'Length', kind: 'int', min: 1 } as InputSpec;
  it('counts the runs of a grid', () => {
    const a = { ...firstRow(int, 20), on: true };
    expect([a.from, a.to, a.step, valuesOf(a)]).toEqual([10, 30, 2, 11]);
    const b = { ...firstRow({ id: 'b', title: 'B', kind: 'bool' } as InputSpec, true), on: true };
    expect(runsOf([a, b])).toBe(22);
    expect(runsOf([{ ...a, on: false }])).toBe(0);
    expect(runsOf([{ ...a, to: 5 }, b])).toBe(0);
    expect(runsOf([{ ...a, step: NaN }])).toBe(0);
    expect(valuesOf({ ...a, from: 0.1, to: 0.3, step: 0.1 })).toBe(3);
    expect(varyOf([a, b])).toEqual([{ input: 'len', from: 10, to: 30, step: 2 }, { input: 'b', values: [true, false] }]);
  });
  it('keeps a first range inside the limits of the input', () => {
    expect(firstRow(int, 1)).toMatchObject({ from: 1, to: 2 });
    expect(firstRow({ ...int, max: 25 } as InputSpec, 20).to).toBe(25);
  });
  it('sorts runs by a measure or an input; those without a value come last', () => {
    const row = (sharpe: number | null, v: number) => ({ sharpe, values: [v] }) as unknown as TrialRow;
    const rows = [row(1, 3), row(null, 1), row(2, 2)];
    expect(sortRuns(rows, 'sharpe', 'desc').map((r) => r.sharpe)).toEqual([2, 1, null]);
    expect(sortRuns(rows, 'sharpe', 'asc').map((r) => r.sharpe)).toEqual([1, 2, null]);
    expect(sortRuns(rows, 'v0', 'asc').map((r) => r.values[0])).toEqual([1, 2, 3]);
  });
});

describe('numbers', () => {
  it('writes them', () => {
    expect([money(1234.5), money(-2, true), money(3, true), money(null)]).toEqual(['1,234.50', '−2.00', '+3.00', '—']);
    expect([percent(-0.5), plain(0.1 + 0.2), compact(12_500), compact(-3e6)]).toEqual(['−0.50%', '0.3', '12.5K', '−3M']);
    expect(niceTicks(0, 1, 4)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(niceTicks(5, 5, 4)).toEqual([5]);
  });
  it('starts on a Monday, as the samples say', () => expect(new Date(START * 1000).getUTCDay()).toBe(1));
});

describe('notes', () => {
  it('name intervals as the page does', () => {
    expect(['1', '10', '60', '240', '1D', '30S'].map(intervalText)).toEqual(['1m', '10m', '1h', '4h', '1D', '30s']);
  });
});
