import { describe, expect, it } from 'vitest';
import { mergeState } from './merge';
import { mergeValue } from './merge-value';
import type { AppState } from '../net/types';

const merge = (base: unknown, mine: unknown, theirs: unknown): unknown => {
  const once = mergeValue(base, mine, theirs);
  expect(mergeValue(base, mine, once), 'done twice').toEqual(once);
  return once;
};

describe('a value that two devices have changed', () => {
  it('has the fields of both', () => {
    expect(merge({ a: 1, b: 1, c: { x: 1, y: 1 } }, { a: 2, b: 1, c: { x: 2, y: 1 } }, { a: 1, b: 3, c: { x: 1, y: 3 } })).toEqual({ a: 2, b: 3, c: { x: 2, y: 3 } });
    expect(merge({ a: 1 }, { a: 2 }, { a: 3 })).toEqual({ a: 2 });
    expect(merge(undefined, { a: 1 }, { b: 1 })).toEqual({ a: 1, b: 1 });
  });

  it('loses what one has removed, unless the other has changed it', () => {
    expect(merge({ a: 1, b: 1, c: 1 }, { b: 1, c: 1 }, { a: 1, b: 1 })).toEqual({ b: 1 });
    expect(merge({ a: 1, b: 1 }, { b: 2 }, { a: 2 })).toEqual({ a: 2, b: 2 });
  });

  it('has the entries of both, what is new at the top stays there', () => {
    expect(merge(['a', 'b'], ['x', 'a', 'b'], ['y', 'a', 'b'])).toEqual(['x', 'y', 'a', 'b']);
    expect(merge(['a', 'b', 'c'], ['c', 'a', 'b'], ['y', 'a', 'b', 'c'])).toEqual(['c', 'y', 'a', 'b']);
    expect(merge(['a', 'b', 'c'], ['a', 'c'], ['a', 'b', 'c', 'z'])).toEqual(['a', 'c', 'z']);
    expect(merge(undefined, ['a'], ['b'])).toEqual(['a', 'b']);
  });

  it('goes into entries with a key, or an id when they have none', () => {
    const [one, two] = [{ key: 'k1', id: 'lib:ema', inputs: { len: 9 } }, { key: 'k2', id: 'lib:ema', inputs: { len: 20 } }];
    const mine = [{ ...one, inputs: { len: 10 } }, two, { key: 'k3', id: 'lib:rsi' }];
    const theirs = [{ ...one, visible: false }, { key: 'k4', id: 'lib:atr' }];
    expect(merge([one, two], mine, theirs)).toEqual([{ key: 'k1', id: 'lib:ema', inputs: { len: 10 }, visible: false }, { key: 'k3', id: 'lib:rsi' }, { key: 'k4', id: 'lib:atr' }]);
  });

  it('takes as a whole what means nothing in parts', () => {
    expect(merge([1, 2], [1, 3], [4, 2])).toEqual([1, 3]);
    expect(merge(['a', 'a'], ['a'], ['a', 'a', 'a'])).toEqual(['a']);
    expect(merge({ from: 1, to: 5 }, { from: 4, to: 5 }, { from: 1, to: 2 })).toEqual({ from: 4, to: 5 });
    expect(merge({ a: 1 }, [1], 'x')).toEqual([1]);
  });
});

it('two tabs that save in the same moment keep the symbols, defaults and views of both', () => {
  const state = (prefs: Record<string, unknown>): AppState => ({ version: 2, activeWatchlist: '', watchlists: [], activeLayout: '', prefs });
  const base = state({ recentSymbols: ['US:SPY'], defaults: { ema: { len: 9 } }, view: { sort: 'name', columns: ['last'] }, theme: 'dark' });
  const mine = state({ recentSymbols: ['US:ONE', 'US:SPY'], defaults: { ema: { len: 9 }, rsi: { len: 7 } }, view: { sort: 'chg', columns: ['last'] }, theme: 'dark' });
  const theirs = state({ recentSymbols: ['US:TWO', 'US:SPY'], defaults: { ema: { len: 12 } }, view: { sort: 'name', columns: ['last', 'vol'] } });
  expect(mergeState(base, mine, theirs).prefs).toEqual({
    recentSymbols: ['US:ONE', 'US:TWO', 'US:SPY'],
    defaults: { ema: { len: 12 }, rsi: { len: 7 } },
    view: { sort: 'chg', columns: ['last', 'vol'] },
  });
});
