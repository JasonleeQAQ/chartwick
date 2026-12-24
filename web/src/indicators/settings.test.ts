import { describe, expect, it } from 'vitest';
import type { IndicatorInstance } from '../chart/state';
import { getLang, setLang } from '../core/i18n';
import { prefs } from '../core/store';
import type { IndicatorRunResult, InputSpec } from '../net/types';
import { barColors } from './bar-colors';
import { changedInputs, changedSources, higherIntervals, inputOption, readSession, writeSession } from './inputs-tab';
import { lacksLibraryNames, loadLibraryNames, settingName } from './library-names';
import { dependents, makesLoop, PRICES, renamed, sourceRefs, symbolKey, withoutKeys } from './sources';
import { inSpans } from './spans';
import { readSpans, spanValues } from './spans-form';
import { readStyles, styleValues } from './style-tab';
import { styled } from './styles';
import { distinctColors } from './distinct-colors';

const ind = (key: string, over: Partial<IndicatorInstance> = {}): IndicatorInstance => ({ key, id: key, visible: true, ...over });
const res: IndicatorRunResult = {
  id: 'x',
  title: 'X',
  short: 'X',
  pane: 'separate',
  precision: 2,
  format: 'price',
  symbol: 'US:SPY',
  tf: '1D',
  t: [1, 2, 3],
  inputs: [],
  plots: [
    { index: 0, title: 'A', style: 'line', color: 'red', width: 1, values: [1, 2, 3] },
    { index: 1, title: 'B', style: 'line', color: 'red', width: 1, values: [1, 2, 3], colors: ['red', 'green', 'red'] },
  ],
  hlines: [{ index: 0, title: 'Top', price: 70, color: 'gray', style: 'dashed', width: 1 }],
  labels: [{ t: 1, yloc: 'price', text: 'a', style: 'none', size: 'auto' }],
  cached: false,
  computeMs: 0,
};

describe('names of inputs in Chinese', () => {
  it('are those of the library only, and what has none stays as it is', async () => {
    const lang = getLang();
    try {
      expect(lacksLibraryNames(), 'in English there is nothing to fetch').toBe(false);
      setLang('zh');
      expect(lacksLibraryNames()).toBe(true);
      await loadLibraryNames();
      expect(lacksLibraryNames()).toBe(false);
      expect(settingName('lib:ema', 'Length')).toBe('周期');
      expect([settingName('lib:chandelier', 'Both'), settingName('lib:strat_macd', 'Both')], 'one word with two meanings').toEqual(['两侧', '双向']);
      expect(settingName('lib:ema', 'Something new')).toBe('Something new');
      for (const id of ['user:abc', 'upstream:supertrend', undefined]) expect(settingName(id, 'Length')).toBe('Length');
      const name = (v: string): string => settingName('lib:ema', v);
      const o = inputOption({ id: 'Source', title: 'Source', kind: 'source', default: 'close', options: ['close', 'hl2'], group: 'Smoothing', tooltip: 'Not known' } as InputSpec, 0, { name });
      expect(o).toMatchObject({ label: '数据源', group: '平滑', tooltip: 'Not known', choices: [{ value: 'close', label: '收盘价' }, { value: 'hl2', label: '(高+低)/2' }] });
      setLang('en');
      expect(settingName('lib:ema', 'Length')).toBe('Length');
    } finally {
      setLang(lang);
    }
  });
});

describe('longer intervals', () => {
  it('has own ones with a star, by length, and the one that is set', () => {
    prefs.set('intervals', ['1m', '90m', '8h']);
    expect(higherIntervals('1h')).toEqual(['90m', '2h', '3h', '4h', '8h', '1D', '3D', '1W', '1M', '3M', '6M', '12M']);
    expect(higherIntervals('1M', '7h')).toEqual(['7h', '3M', '6M', '12M']);
  });
});

describe('styles', () => {
  it('keeps nothing when the form is as the script wants it', () => {
    expect(readStyles(res, styleValues(res))).toBeUndefined();
  });
  it('comes back from the form as it went in', () => {
    const styles = { items: { 'plot:0': { visible: false, width: 3 }, 'plot:1': { colors: { green: 'blue' } }, 'hline:0': { price: 80 }, labels: { visible: false } }, precision: 4, scaleLabels: false };
    expect(readStyles(res, styleValues(res, styles))).toEqual(styles);
  });
  it('changes the look and leaves values alone', () => {
    const out = styled(res, { items: { 'plot:0': { visible: false }, 'plot:1': { colors: { green: 'blue' } }, 'hline:0': { price: 80 }, labels: { visible: false } } });
    expect(out.plots[0].hidden).toBe(true);
    expect(out.plots[1].colors).toEqual(['red', 'blue', 'red']);
    expect(out.plots[1].values).toBe(res.plots[1].values);
    expect(out.hlines?.[0].price).toBe(80);
    expect(out.labels).toBeUndefined();
    expect(styled(res, undefined)).toBe(res);
  });
  it('gives up on colours when there are too many', () => {
    expect(distinctColors([['a', null, 'b', 'a']])).toEqual(['a', 'b']);
    expect(distinctColors([Array.from({ length: 9 }, (_, i) => String(i))])).toBeNull();
  });
});

describe('inputs', () => {
  const spec = (over: Partial<InputSpec>): InputSpec => ({ id: 'in_0', index: 0, title: 'Len', kind: 'int', default: 14, ...over });
  it('puts inputs of one line on one row', () => {
    const a = spec({ inline: 'x' });
    expect(inputOption(spec({ inline: 'x' }), 1, {}, a).inline).toBe(true);
    expect(inputOption(spec({ inline: 'y' }), 1, {}, a).inline).toBeUndefined();
    expect(inputOption(spec({ inline: 'x' }), 1, {}, a)).toMatchObject({ named: true, label: 'Len' });
    expect(inputOption(spec({ inline: 'x', title: 'Len 2', untitled: true }), 1, {}, a)).toMatchObject({ named: false, label: 'Len 2' });
    expect(inputOption(spec({ inline: 'x', group: 'g' }), 1, {}, a).inline).toBeUndefined();
  });
  it('keeps plots of other indicators apart from values', () => {
    const specs = [spec({}), spec({ id: 'in_1', kind: 'source', default: 'close' })];
    const v = { i0: 20, i1: '@ind-2:1' };
    expect(changedInputs(specs, v)).toEqual({ in_0: 20 });
    expect(changedSources(specs, v)).toEqual({ in_1: { key: 'ind-2', plot: 1 } });
  });
  it('reads and writes sessions', () => {
    expect(readSession('0930-1600:23456')).toEqual({ from: '09:30', to: '16:00', days: '23456' });
    expect(readSession('0930-1200,1300-1600')).toBeNull();
    expect(writeSession({ from: '09:30', to: '16:00', days: '1234567' })).toBe('0930-1600');
    expect(writeSession({ from: '18:00', to: '00:00', days: '2' })).toBe('1800-2400:2');
  });
});

describe('sources', () => {
  const list = [ind('rsi', { inputs: { in_0: 7 } }), ind('sma', { sources: { in_1: { key: 'rsi', plot: 0 } } }), ind('ema', { sources: { in_1: { key: 'sma', plot: 2 } } }), ind('atr')];
  const find = (k: string) => {
    const inst = list.find((i) => i.key === k);
    return inst && { inst };
  };
  it('finds what is based on an indicator, also by way of others', () => {
    expect(dependents(list, ['rsi'])).toEqual(['sma', 'ema']);
    expect(withoutKeys(list, ['rsi', 'sma', 'ema']).map((i) => i.key)).toEqual(['atr']);
    expect(makesLoop(list, 'rsi', 'ema')).toBe(true);
    expect(makesLoop(list, 'ema', 'atr')).toBe(false);
  });
  it('follows an indicator to another key', () => {
    const next = renamed(list, 'rsi', 'mine');
    expect(next.map((i) => i.key)).toEqual(['mine', 'sma', 'ema', 'atr']);
    expect(next[1].sources).toEqual({ in_1: { key: 'mine', plot: 0 } });
    expect(next[2]).toEqual(list[2]);
  });
  it('describes the whole chain for the server', () => {
    expect(sourceRefs(list[2], find)).toMatchObject({ in_1: { id: 'sma', plot: 2, sources: { in_1: { id: 'rsi', plot: 0, inputs: { in_0: 7 } } } } });
  });
  it('leaves out loops and what is gone', () => {
    // Another symbol is read by a script of its own, whatever its name holds.
    const on = sourceRefs(ind('s', { sources: { in_0: { key: symbolKey('US:MS"FT\\'), plot: PRICES.indexOf('high') } } }), find)?.in_0;
    expect(on).toMatchObject({ plot: 2, source: expect.stringContaining('s = "US:MSFT"\n') });
    const a = ind('a', { sources: { x: { key: 'b', plot: 0 } } });
    const b = ind('b', { sources: { x: { key: 'a', plot: 0 } } });
    expect(sourceRefs(a, (k) => (k === 'b' ? { inst: b } : { inst: a }))?.x.sources).toBeUndefined();
    expect(sourceRefs(ind('c', { sources: { x: { key: 'zz', plot: 0 } } }), find)).toBeUndefined();
  });
});

describe('visibility by class of interval', () => {
  it('compares the count within its class', () => {
    const spans = { minutes: { from: 5, to: 30 }, days: false as const };
    expect(['1m', '5m', '45m', '1h', '1D', '1W'].map((tf) => inSpans(spans, tf))).toEqual([false, true, false, true, false, true]);
    expect(inSpans({ hours: { from: 1, to: 1 } }, '90m')).toBe(false);
  });
  it('comes back from the form, and takes over limits set from the menu', () => {
    expect(readSpans(spanValues({}))).toBeUndefined();
    const spans = { minutes: { from: 5, to: 30 }, days: false as const };
    expect(readSpans(spanValues({ spans }))).toEqual(spans);
    expect(readSpans(spanValues({ intervals: { from: '4h', to: '1D' } }))).toEqual({ seconds: false, minutes: false, hours: { from: 4, to: 24 }, days: { from: 1, to: 1 }, weeks: false, months: false });
  });
});

it('bars take the colour of the last script that gives one', () => {
  const run = (t1: number, t2: number, c: string) => ({ ...res, barcolors: [{ runs: [{ t1, t2, c }] }] });
  const by = barColors([run(1, 5, 'red'), run(3, 4, 'blue')]);
  expect([0, 1, 3, 4, 5, 6].map((t) => by?.(t))).toEqual([undefined, 'red', 'blue', 'blue', 'red', undefined]);
  expect(barColors([res])).toBeNull();
});
