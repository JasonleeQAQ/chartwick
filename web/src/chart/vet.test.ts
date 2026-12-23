import { expect, it } from 'vitest';
import './setup';
import './types';
import { putBack, stillLeft, type Left } from '../core/left';
import { fullSettings } from './settings';
import { chartTypes } from './types/registry';
import { vetChart, vetIndicators, vetLook } from './vet';

const dflt = { symbol: 'TVC:SPX', tf: '1D' };

it('takes over everything the page itself stores', () => {
  const typeOptions = Object.fromEntries(chartTypes().map((d) => [d.id, { ...d.defaults }]));
  for (const { id } of chartTypes()) {
    const raw = { symbol: 'US:AAPL', tf: '1h', type: id, typeOptions, settings: fullSettings({}), indicators: [] };
    expect(vetChart(raw, dflt)).toEqual(raw);
  }
});

it('leaves out only the field that cannot be used, and puts it back when the chart is stored', () => {
  const raw = {
    symbol: 'US:AAPL',
    tf: '1h',
    type: 'hologram',
    settings: { canvas: { marginTop: 1e9, marginBottom: 12, later: 1 }, symbol: { timezone: 'Mars/Base', precision: 2 }, scales: 7 },
    session: 'overnight',
    scale: { mode: 'log', invert: 'yes' },
    indicators: [{ key: 'a', id: 'lib:rsi', visible: true, styles: { items: { 'plot:0': { color: 'zzz', width: 2 } } } }, { key: 'b' }, 4, { key: 'c', id: 'lib:ema', visible: false, layer: 9 }],
    compares: [{ key: 'c1', symbol: 'US:MSFT', width: -4 }],
  };
  const out = vetChart(raw, dflt);
  const { left, ...chart } = out;
  expect(chart).toEqual({
    symbol: 'US:AAPL',
    tf: '1h',
    type: 'candles',
    settings: { canvas: { marginBottom: 12, later: 1 }, symbol: { precision: 2 } },
    scale: { mode: 'log' },
    indicators: [
      { key: 'a', id: 'lib:rsi', visible: true, styles: { items: { 'plot:0': { width: 2 } } } },
      { key: 'c', id: 'lib:ema', visible: false },
    ],
    compares: [{ key: 'c1', symbol: 'US:MSFT' }],
  });
  expect(stillLeft(chart, left ?? [])).toEqual(left);
  expect(putBack(chart, left)).toEqual(raw);
});

it('keeps the further axis of a scale, and no other name of one', () => {
  const chart = (axis: unknown) => ({ ...dflt, type: 'candles', indicators: [{ key: 'a', id: 'lib:rsi', visible: true, scale: 'none', axis }], compares: [{ key: 'c1', symbol: 'US:MSFT', scale: 'none', axis }] });
  expect(vetChart(chart('right2'), dflt)).toEqual(chart('right2'));
  for (const bad of ['right9', 'top2', 2]) {
    const out = vetChart(chart(bad), dflt);
    expect(out.indicators?.[0]).toEqual({ key: 'a', id: 'lib:rsi', visible: true, scale: 'none' });
    expect(out.compares?.[0]).toEqual({ key: 'c1', symbol: 'US:MSFT', scale: 'none' });
  }
});

it('forgets what the user has changed or removed since', () => {
  const { left = [], ...chart } = vetChart({ type: 'hologram', settings: { canvas: { marginTop: 'x' } }, indicators: [{ key: 'a', id: 'lib:rsi', layer: 9 }] }, dflt);
  const paths = (state: object): string[] => stillLeft(state, left).map((l) => l.path.join('.'));
  expect(paths(chart)).toEqual(['type', 'settings.canvas.marginTop', 'indicators.a.layer']);
  expect(paths({ ...chart, type: 'line' })).toEqual(['settings.canvas.marginTop', 'indicators.a.layer']);
  expect(paths({ ...chart, settings: { canvas: { marginTop: 5 } } })).toEqual(['type', 'indicators.a.layer']);
  expect(paths({ ...chart, indicators: [] })).toEqual(['type', 'settings.canvas.marginTop']);
});

it('takes what is usable of a template', () => {
  const left: Left[] = [];
  expect(vetLook({ type: 'line', typeOptions: { line: { width: 1e40, color: '#ffffff' } }, settings: 'none' }, left)).toEqual({ type: 'line', typeOptions: { line: { color: '#ffffff' } } });
  expect(left.map((l) => l.path.join('.'))).toEqual(['typeOptions.line.width', 'settings']);
  expect(vetIndicators({ no: 'list' }, [])).toEqual([]);
});
