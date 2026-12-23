// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { setLang, t } from '../../core/i18n';
import type { QuoteItem } from '../../net/types';
import type { Stats } from '../../panels/details/api';
import type { EconomicEvent } from '../calendar/api';
import { EMPTY as ALL } from '../calendar/state';
import './messages';
import { EMPTY, isSilent, nextSort, ordered, readView, valuesOf } from './model';
import { GROUP_IDS, regionsOf, symbolsOf, TILES } from './places';
import { codeOf } from './text';
import { around } from './today';

const quote = (last: number, open: number): QuoteItem => ({ symbol: 'TVC:SPX', last, open, chg: last / open - 1 });
const stats = (over: Partial<Stats> = {}): Stats => ({
  source: 'x', asOf: 0, since: '', low52: null, high52: null, volume10: null, volume30: null, beta: [], volatility: { day: null, week: null, month: null, year: null },
  day: { date: '2026-12-22', open: 99, high: 101, low: 98, close: 100, volume: null, before: 80, over: true },
  spans: [{ id: '1W', base: 50, date: '2026-12-15' }, { id: '5Y', base: 10, date: '2021-12-22' }],
  ...over,
});

afterEach(() => setLang('en'));

describe('the markets of the overview', () => {
  it('has each once, with a name in both languages', () => {
    const all = GROUP_IDS.flatMap(symbolsOf);
    expect(new Set(all).size).toBe(all.length);
    expect(TILES.every((s) => all.includes(s))).toBe(true);
    for (const lang of ['en', 'zh'] as const) {
      setLang(lang);
      for (const s of all) expect(t(`world.${s}`), s).not.toBe(`world.${s}`);
      for (const g of GROUP_IDS) for (const r of regionsOf(g)) expect(t(`world.${r.id}`), r.id).not.toBe(`world.${r.id}`);
    }
  });

  it('writes a code of digits with its exchange', () => {
    expect([codeOf('SSE:000001'), codeOf('FX:EURUSD'), codeOf('SHFE:au')]).toEqual(['SSE:000001', 'EURUSD', 'au']);
  });
});

describe('the figures of a row', () => {
  it('tells every change by the live price', () => {
    const v = valuesOf(quote(110, 100), stats());
    expect(v).toEqual({ last: 110, chg: 10, pct: expect.closeTo(10), '1W': expect.closeTo(120) });
  });
  it('takes the last bar with its own day before while there is no quote', () => {
    expect(valuesOf(undefined, stats())).toMatchObject({ last: 100, chg: 20, pct: expect.closeTo(25), '1W': expect.closeTo(100) });
  });
  it('makes up nothing', () => {
    expect(valuesOf(undefined, null)).toEqual({});
    expect(valuesOf(quote(110, 0), null)).toEqual({ last: 110 });
    expect(valuesOf(undefined, stats({ day: null }))).toEqual({});
  });
  it('is silent only when the source has answered with nothing', () => {
    expect(isSilent(undefined, undefined)).toBe(false);
    expect(isSilent(undefined, null)).toBe(true);
    expect(isSilent(quote(1, 1), null)).toBe(false);
  });
});

describe('the order', () => {
  it('goes one way, the other way and back', () => {
    const down = nextSort(null, 'pct');
    const up = nextSort(down, 'pct');
    expect([down, up, nextSort(up, 'pct')]).toEqual([{ by: 'pct', up: false }, { by: 'pct', up: true }, null]);
    expect(nextSort(down, 'name')).toEqual({ by: 'name', up: true });
  });
  it('has what is not known last either way', () => {
    const v: Record<string, number | undefined> = { a: 1, b: undefined, c: 3 };
    const by = (up: boolean): string[] => ordered(['a', 'b', 'c'], { by: 'pct', up }, (s) => v[s]);
    expect([by(true), by(false), ordered(['b', 'a'], null, () => 0)]).toEqual([['a', 'c', 'b'], ['c', 'a', 'b'], ['b', 'a']]);
  });
  it('reads what another version stored', () => {
    expect(readView(undefined)).toEqual(EMPTY);
    expect(readView({ group: 'bonds', sort: { by: 'cap', up: true } })).toEqual(EMPTY);
    expect(readView({ group: 'futures', sort: { by: '1M' } })).toEqual({ group: 'futures', sort: { by: '1M', up: false } });
  });
});

describe('the calendar of the start page', () => {
  const at = (n: number, level = 2): EconomicEvent => ({ id: String(n), at: n, country: 'US', title: '', name: '', level, topic: 'jobs' });
  it('has the last two and the next eight that the calendar lets through', () => {
    const list = [5, 1, 2, 3, ...Array.from({ length: 12 }, (_, i) => 10 + i)].map((n) => at(n));
    expect(around(list, ALL, 5).map((e) => e.at)).toEqual([3, 5, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(around([at(1), at(9, 1), at(10)], ALL, 5).map((e) => e.at)).toEqual([1, 10]);
    expect(around([at(1), at(2), at(3)], ALL, 5).map((e) => e.at)).toEqual([2, 3]);
  });
});
