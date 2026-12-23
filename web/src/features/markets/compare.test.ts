import { describe, expect, it } from 'vitest';
import { canCross, comparisonQuery, fitsRight, readComparison, rightSides } from './compare';
import { market, MARKETS } from './market';
import { EMPTY, isNumber, keyOf, kindOf, lengthsOf, queryOf, readScreen, withCondition, withoutCondition, type Condition } from './model';
import { isParam, lengthOf, paramName, withDays } from './params';
import { conditionText } from './technical-view';

const where = (raw: unknown[], m = MARKETS.stocks): Condition[] => readScreen({ where: raw }, m).where;
const asked = (w: Condition[]): string[] => new URLSearchParams(queryOf({ ...EMPTY, where: w }, { offset: 0, limit: 1 })).getAll('f');

describe('columns with a length of their own', () => {
  it('are known within the limits of the server', () => {
    expect(['rsi.2', 'rsi.100', 'sma.200', 'ema.2'].every(isParam)).toBe(true);
    expect(['rsi.1', 'rsi.101', 'sma.201', 'sma.050', 'sma50', 'roe.t', 'sma.', 'cci.20'].some(isParam)).toBe(false);
    expect([withDays('rsi', 14), withDays('rsi', 21), withDays('sma', 201)]).toEqual(['rsi', 'rsi.21', null]);
    expect([lengthOf('rsi')?.days, lengthOf('ema.9')?.days, lengthOf('sma50')]).toEqual([14, 9, null]);
    expect([kindOf('sma.50'), kindOf('rsi.21'), kindOf('sma50'), isNumber('ema.30'), paramName('ema.30')]).toEqual(['price', 'ratio', 'percent', true, 'EMA 30']);
  });
  it('are asked for like the others, eight at most, for stocks only', () => {
    const s = readScreen({ cols: ['price', 'sma.50', 'rsi.21'], sort: 'rsi.21' }, MARKETS.stocks);
    expect(queryOf(s, { offset: 0, limit: 1 })).toContain('sort=rsi.21');
    expect(queryOf(s, { offset: 0, limit: 1 })).toContain('cols=sma.50%2Crsi.21');
    const many = readScreen({ cols: Array.from({ length: 12 }, (_, i) => `sma.${i + 2}`), sort: 'ema.9', where: [{ col: 'price', op: 'gt', right: 'ema.20' }] }, MARKETS.stocks);
    expect(lengthsOf(many).size).toBe(8);
    expect([many.sort, many.where.length]).toEqual(['ema.9', 1]);
    const funds = readScreen({ cols: ['price', 'sma.50'], sort: 'sma.50', where: [{ col: 'price', op: 'gt', right: 'sma.50' }] }, MARKETS.funds);
    expect([funds.cols, funds.sort, funds.where]).toEqual([['price'], 'cap', []]);
  });
});

describe('comparisons', () => {
  it('are written as the server reads them', () => {
    const w = where([
      { col: 'price', op: 'gt', right: 'ema.50' }, { col: 'ema.20', op: 'up', right: 'ema.50', bars: 3 }, { col: 'rsi', op: 'out', right: '30,70' },
      { col: 'rsi', op: 'eq', right: '50.0' }, { col: 'rsi', op: 'down', right: '70' }, { col: 'cap', from: 1e10 },
    ]);
    expect(asked(w)).toEqual(['price:gt:ema.50', 'ema.20:up:ema.50:3', 'rsi:out:30,70', 'rsi:eq:50.0', 'rsi:down:70', 'cap:10000000000:']);
    expect(comparisonQuery('price', { op: 'up', right: 'sma.50', bars: 1 })).toBe('price:up:sma.50');
  });
  it('leave out what the server would refuse', () => {
    expect(where([
      { col: 'price', op: 'gt', right: 'rsi' }, { col: 'price', op: 'gt', right: 'price' }, { col: 'cap', op: 'up', right: '5' }, { col: 'open', op: 'up', right: 'sma.50' }, { col: 'price', op: 'up', right: 'open' },
      { col: 'rsi', op: 'out', right: '70,30' }, { col: 'rsi', op: 'out', right: '30' }, { col: 'rsi', op: 'near', right: '30' }, { col: 'rsi', op: 'gt', right: '1e5' }, { col: 'rsi', op: 'gt', right: 5 }, { col: 'nosuch', op: 'gt', right: '5' }, null,
    ])).toEqual([]);
    expect(where([{ col: 'price', op: 'eq', right: '5' }, { col: 'price', op: 'gt', right: 'open' }, { col: 'pct', op: 'out', right: '-5,5' }], MARKETS.coins).map(keyOf)).toEqual(['price eq 5', 'pct out -5,5']);
    expect(readComparison('rsi', { op: 'up', right: '30', bars: 99 }, true)?.bars).toBe(10);
  });
  it('compare what has the same unit', () => {
    expect(rightSides('price', false).ids).toContain('open');
    expect(rightSides('price', true)).toEqual({ ids: [], families: ['sma', 'ema'] });
    expect([fitsRight('sma.20', 'sma.50', true), fitsRight('sma.50', 'sma.50', true), fitsRight('rsi', 'stoch', true), fitsRight('macd', 'macdSignal', true)]).toEqual([true, false, false, true]);
    expect([canCross('volume'), rightSides('cap', false).ids]).toEqual([false, []]);
  });
  it('stand beside the range of the same column; a changed one keeps its place', () => {
    let s = withCondition(EMPTY, { col: 'price', from: 10 });
    s = withCondition(s, { col: 'price', op: 'gt', right: 'sma.50' });
    s = withCondition(s, { col: 'price', op: 'gt', right: 'sma.200' });
    expect(s.where.map(keyOf)).toEqual(['price', 'price gt sma.50', 'price gt sma.200']);
    s = withCondition(s, { col: 'price', op: 'gt', right: 'sma.200' }, 'price gt sma.50');
    expect(s.where.map(keyOf)).toEqual(['price', 'price gt sma.200']);
    s = withCondition(s, { col: 'price' }, 'price gt sma.200');
    expect(s.where.map(keyOf)).toEqual(['price']);
    expect(withoutCondition(s, 'price').where).toEqual([]);
  });
  it('are told in words', () => {
    market.set('stocks');
    const text = (c: Condition): string => conditionText(c);
    expect(text({ col: 'price', op: 'gt', right: 'sma.50' })).toBe('> SMA 50');
    expect(text({ col: 'rsi', op: 'out', right: '30,70' })).toBe('< 30 or > 70');
    expect(text({ col: 'ema.20', op: 'up', right: 'ema.50', bars: 3 })).toBe('crosses above EMA 50 (3 days)');
    expect([text({ col: 'pct', op: 'eq', right: '1.50' }), text({ col: 'cap', op: 'gt', right: '25000000000' })]).toEqual(['= 1.50%', '> 25B']);
  });
});
