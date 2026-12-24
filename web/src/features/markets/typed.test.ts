import { describe, expect, it } from 'vitest';
import { setLang } from '../../core/i18n';
import './page-messages';
import './technical-messages';
import './fundamental-messages';
import './compare-messages';
import './messages';
import './movers-messages';
import './pairs-messages';
import './countries-messages';
import './extended-messages';
import { find, type FindItem } from './find-item';
import { namesOf, scoreOf } from './find-words';
import { familyOf, usual } from './fundamental';
import { MARKETS } from './market';
import { STOCKS, type Condition } from './model';
import { movedTo, readPins } from './pin-order';
import { sideColumns } from './scan-model';
import { columnsTyped, conditionsTyped, hasSign, lengthTyped, numberTyped } from './typed';

const first = (text: string, m = STOCKS): Condition | undefined => conditionsTyped(text, m)[0];

describe('a condition as it is typed', () => {
  it.each<[string, Condition]>([
    ['price > ema50', { col: 'price', op: 'gt', right: 'ema.50' }],
    ['Price > EMA 50', { col: 'price', op: 'gt', right: 'ema.50' }],
    ['close above sma(200)', { col: 'price', op: 'gt', right: 'sma.200' }],
    ['价格 > 50日均线', { col: 'price', op: 'gt', right: 'sma.50' }],
    ['股价高于ema20', { col: 'price', op: 'gt', right: 'ema.20' }],
    ['rsi < 30', { col: 'rsi', op: 'lt', right: '30' }],
    ['rsi(7) >= 70', { col: 'rsi.7', op: 'ge', right: '70' }],
    ['rsi 14 <= 30.5', { col: 'rsi', op: 'le', right: '30.5' }],
    ['市值 > 100亿', { col: 'cap', op: 'gt', right: '10000000000' }],
    ['市值＞1.5万亿', { col: 'cap', op: 'gt', right: '1500000000000' }],
    ['market cap > 2.5bn', { col: 'cap', op: 'gt', right: '2500000000' }],
    ['成交量 大于 100万', { col: 'volume', op: 'gt', right: '1000000' }],
    ['量 > 均量', { col: 'volume', op: 'gt', right: 'avgVolume' }],
    ['pe 10-20', { col: 'pe', from: 10, to: 20 }],
    ['p/e between 20 and 10', { col: 'pe', from: 10, to: 20 }],
    ['市盈率介于10到20之间', { col: 'pe', from: 10, to: 20 }],
    ['chg % -5 to -2', { col: 'pct', from: -5, to: -2 }],
    ['rsi outside 30 and 70', { col: 'rsi', op: 'out', right: '30,70' }],
    ['ema20 crosses above ema50', { col: 'ema.20', op: 'up', right: 'ema.50', bars: 1 }],
    ['ema20 crosses above ema50 in 5 days', { col: 'ema.20', op: 'up', right: 'ema.50', bars: 5 }],
    ['ema20 上穿 ema50 3天内', { col: 'ema.20', op: 'up', right: 'ema.50', bars: 3 }],
    ['price crosses below 200 day sma', { col: 'price', op: 'down', right: 'sma.200', bars: 1 }],
    ['ema50 > 5%', { col: 'ema50', op: 'gt', right: '5' }],
    ['roe > 20%', { col: 'roe.t', op: 'gt', right: '20' }],
    ['revenue growth quarterly > 20', { col: 'revenueG.q', op: 'gt', right: '20' }],
    ['股息率 >= 3', { col: 'divYield', op: 'ge', right: '3' }],
    ['rating > 0.5', { col: 'rating', from: 0.5 }],
  ])('%s', (text, want) => expect(first(text)).toEqual(want));

  it('is none when the sides do not go together, or a side is missing', () => {
    for (const text of ['price > rsi', 'price > many', 'nothing > 5', 'price >', '> 5', 'volume crosses above avg volume', 'price > sma500', 'rsi', '']) expect(conditionsTyped(text, STOCKS), text).toEqual([]);
    expect([hasSign('price > many'), hasSign('turnover'), hasSign('interest cover'), hasSign('pe 10-20')]).toEqual([true, false, false, true]);
  });
  it('offers what an unfinished name can mean', () => {
    expect(conditionsTyped('vol > 1m', STOCKS).map((c) => c.col)[0]).toBe('volume');
    expect(conditionsTyped('rev > 1b', STOCKS).map((c) => c.col)).toContain('revenue.t');
  });
  it('knows only the columns of the market', () => {
    expect(first('price > ema50', MARKETS.coins)).toBeUndefined();
    expect(first('fdv > 1b', MARKETS.coins)).toEqual({ col: 'diluted', op: 'gt', right: '1000000000' });
    expect(first('rsi < 30', MARKETS.hk)).toBeDefined();
    expect(first('rsi < 30', MARKETS.coins)).toBeUndefined();
    expect(first('rsi < 30', MARKETS.funds)).toEqual({ col: 'rsi', op: 'lt', right: '30' });
  });
  it('reads lengths and numbers', () => {
    expect(['ema50', 'EMA 50', 'ema.50', '50日均线', '50-day ema', 'ma20', 'rsi 14', 'ema 500', 'ema'].map(lengthTyped)).toEqual(['ema.50', 'ema.50', 'ema.50', 'sma.50', 'ema.50', 'sma.20', 'rsi', null, null]);
    expect(['1.10', '$2,000', '1.1亿', '-3%', '3 million', '1e5', 'x', ''].map(numberTyped)).toEqual(['1.10', '2000', '110000000', '-3', '3000000', null, null, null]);
  });
});

const isListed = (id: string): boolean => {
  const family = familyOf(id);
  return !family || id === usual(family);
};

describe('the search', () => {
  // As in the list: one line for all periods of a figure
  const items = STOCKS.numbers.filter(isListed).map((id): FindItem => ({ id, label: id, group: '', names: namesOf(id), about: [], run: () => undefined }));
  const ids = (q: string, recent: string[] = []): string[] => find(items, q, recent).map((x) => x.id);
  it('finds by abbreviation and by meaning, in both languages whichever is shown', () => {
    for (const lang of ['en', 'zh'] as const) {
      setLang(lang);
      expect(ids('volume')[0]).toBe('volume');
      expect(ids('量').slice(0, 3)).toContain('volume');
      expect(ids('量')).toEqual(expect.arrayContaining(['volume', 'avgVolume', 'relVolume']));
      expect(ids('ema').slice(0, 3).sort()).toEqual(['ema20', 'ema200', 'ema50']);
      expect(ids('均线')).toEqual(expect.arrayContaining(['sma50', 'ema50', 'smaCross', 'ratingAvg']));
      expect([ids('mcap')[0], ids('市值')[0], ids('fcf')[0], ids('p/e')[0], ids('return on equity')[0], ids('布林')[0].slice(0, 4), ids('分红').length > 1]).toEqual(['cap', 'cap', 'fcf.t', 'pe', 'roe.t', 'boll', true]);
      expect(ids('qqqq')).toEqual([]);
    }
    setLang('en');
  });
  it('puts what was used last before its equals', () => {
    expect(ids('ema', ['ema200'])[0]).toBe('ema200');
    expect(scoreOf('e', ['price'])).toBe(0);
  });
  it('names columns by one name only once', () => {
    const typed = (text: string): string => columnsTyped(text, STOCKS)[0];
    expect(['price', 'eps', 'net income', '利润', '每股收益', 'yield', 'atr %', 'atr'].map(typed)).toEqual(['price', 'epsD.t', 'income.t', 'income.t', 'epsD.t', 'divYield', 'atrPct', 'atr']);
  });
});

describe('buttons and columns', () => {
  it('are moved', () => {
    expect([movedTo(['a', 'b', 'c'], 'a', 3), movedTo(['a', 'b', 'c'], 'c', 0), movedTo(['a', 'b', 'c'], 'b', 1), movedTo(['a'], 'x', 0)]).toEqual([['b', 'c', 'a'], ['c', 'a', 'b'], ['a', 'b', 'c'], ['a']]);
    expect([readPins(null), readPins(['a', 'a', 3, ''])]).toEqual([[], ['a']]);
  });
  it('stand by what was asked for beside the chart', () => {
    expect(sideColumns(['price', 'pct', 'p0', 'p1'], { where: [{ col: 'p1', op: 'above', a: 1 }], sort: 'p0' })).toEqual(['pct', 'p1', 'p0', 'price']);
  });
});
