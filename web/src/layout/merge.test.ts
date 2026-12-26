import { describe, expect, it } from 'vitest';
import type { ChartCellState } from '../chart/state';
import { mergeLayout } from './merge';
import { defaultLayout, newCell, normalizeLayout, storedLayout, type LayoutDoc } from './model';

const ema = { key: 'k1', id: 'lib:ema', visible: true, inputs: { len: 9 } };
const rsi = { key: 'k2', id: 'lib:rsi', visible: true };
const base: LayoutDoc = { ...defaultLayout('Mine'), charts: [newCell('c1', { symbol: 'US:SPY', indicators: [ema] })] };
const changed = (over: Partial<ChartCellState>, more: Partial<LayoutDoc> = {}): LayoutDoc => ({ ...base, ...more, charts: [{ ...base.charts[0], ...over }] });

const merge = (mine: LayoutDoc, theirs: LayoutDoc): LayoutDoc => {
  const once = mergeLayout(base, mine, theirs);
  expect(mergeLayout(base, mine, once), 'done twice').toEqual(once);
  expect(storedLayout(normalizeLayout(once)), 'a layout as the page would store it').toEqual(once);
  return once;
};

describe('a layout that two devices have changed', () => {
  it('has the indicator of one and the interval, name and type of the other', () => {
    const out = merge(changed({ indicators: [ema, rsi] }), changed({ tf: '1h', type: 'line' }, { name: 'Renamed' }));
    expect(out.name).toBe('Renamed');
    expect(out.charts[0]).toMatchObject({ tf: '1h', type: 'line', symbol: 'US:SPY', indicators: [ema, rsi] });
  });

  it('has the inputs both have changed, and not what one removed', () => {
    const mine = changed({ indicators: [{ ...ema, inputs: { len: 20 } }] });
    const theirs = changed({ indicators: [{ ...ema, visible: false }, rsi] });
    expect(merge(mine, theirs).charts[0].indicators).toEqual([{ ...ema, inputs: { len: 20 }, visible: false }, rsi]);
    expect(merge(changed({ indicators: [] }), changed({ indicators: [ema, rsi] })).charts[0].indicators).toEqual([rsi]);
  });

  it('keeps the place this page has scrolled to, whatever else changed', () => {
    const range = { from: 100, to: 200 };
    const mine = changed({ range, barSpacing: 4 }, { active: 0 });
    const theirs = changed({ symbol: 'US:QQQ', range: { from: 5, to: 6 }, barSpacing: 9 });
    expect(merge(mine, theirs).charts[0]).toMatchObject({ symbol: 'US:QQQ', range, barSpacing: 4 });
    expect(merge(changed({ tf: '5m' }), theirs).charts[0]).not.toHaveProperty('range');
  });

  it('takes an arrangement with its sizes and charts, and a scale as a whole', () => {
    const second = newCell('c2', { symbol: 'US:MSFT' });
    const theirs: LayoutDoc = { ...base, grid: '2h', charts: [{ ...base.charts[0], scale: { mode: 'log' } }, second] };
    const mine = changed({ symbol: 'US:AAPL', scale: { auto: false } });
    const out = merge(mine, theirs);
    expect([out.grid, out.charts.map((c) => c.symbol)]).toEqual(['2h', ['US:AAPL', 'US:MSFT']]);
    expect(out.charts[0].scale).toEqual({ auto: false });
  });

  it('has the id under which the other device stored an indicator, and one that nobody here knows as it was', () => {
    const later = { key: 'k3', id: 'extra:from_later', visible: true, inputs: { any: 'thing', list: [1] } };
    const old = changed({ indicators: [{ ...ema, id: 'mine:average' }, later] });
    const mine = { ...base, charts: [{ ...base.charts[0], indicators: [{ ...ema, id: 'extra:average', inputs: { len: 20 } }, later] }] };
    const was = { ...base, charts: [{ ...base.charts[0], indicators: [{ ...ema, id: 'extra:average' }, later] }] };
    const out = mergeLayout(was, mine, old);
    expect(out.charts[0].indicators).toEqual([{ ...ema, id: 'mine:average', inputs: { len: 20 } }, later]);
    expect(storedLayout(normalizeLayout(out)).charts[0].indicators).toEqual(out.charts[0].indicators);
  });
});
