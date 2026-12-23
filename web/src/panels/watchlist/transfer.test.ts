import { describe, expect, it } from 'vitest';
import type { SymbolInfo } from '../../net/types';
import { readList, resolveList, writeList } from './transfer';

const server: Record<string, Partial<SymbolInfo> | null> = {
  'NASDAQ:AAPL': { symbol: 'US:AAPL', kind: 'stock' },
  'US:AAPL': { symbol: 'US:AAPL', kind: 'stock' },
  'CME_MINI:NQ1!': { symbol: 'CME:NQ', kind: 'future' },
  'NYSE:GONE': { symbol: 'US:GONE', kind: 'stock', unlisted: true },
  'FOO:BAR': { symbol: 'FOO:BAR', kind: 'crypto', unlisted: true },
  hello: { symbol: 'hello', kind: 'crypto', currency: '' },
  BTCUSDT: { symbol: 'BTCUSDT', kind: 'crypto', currency: 'USDT' },
  'a b': null,
};
const info = (name: string): SymbolInfo | null => (server[name] ?? null) as SymbolInfo | null;

describe('watchlist files', () => {
  it('are read with their sections, and what is no symbol is told', () => {
    const r = resolveList(readList('\uFEFFNASDAQ:AAPL,a b\r\n###Coins, BTCUSDT ,hello;US:AAPL\nFOO:BAR,CME_MINI:NQ1!,NYSE:GONE,###Empty'), info);
    expect(r).toEqual({
      sections: [
        { name: '', symbols: [{ symbol: 'US:AAPL' }] },
        { name: 'Coins', symbols: [{ symbol: 'BTCUSDT' }, { symbol: 'CME:NQ' }, { symbol: 'US:GONE' }] },
        { name: 'Empty', symbols: [] },
      ],
      count: 4,
      unknown: ['a b', 'hello', 'FOO:BAR'],
      unlisted: ['NYSE:GONE'],
      repeated: 1,
      over: 0,
    });
  });

  it('stop at what a list holds', () => {
    const r = resolveList(readList(Array.from({ length: 1200 }, (_, i) => `US:S${i}`).join()), (n) => ({ symbol: n, kind: 'stock' }) as SymbolInfo);
    expect([r.count, r.over]).toEqual([1000, 200]);
    const many = resolveList(readList(Array.from({ length: 120 }, (_, i) => `###${i},US:S${i}`).join()), (n) => ({ symbol: n, kind: 'stock' }) as SymbolInfo);
    expect([many.sections.length, many.count, many.sections[99].symbols.length]).toEqual([100, 120, 21]);
  });

  it('are written with the exchange of each symbol', () => {
    const l = [
      { name: '', symbols: [{ symbol: 'US:AAPL' }] },
      { name: 'A, b', symbols: [{ symbol: 'CME:NQ' }] },
    ];
    expect(writeList(l, (s) => ({ 'US:AAPL': 'NASDAQ:AAPL' })[s] ?? s)).toBe('NASDAQ:AAPL,###A  b,CME:NQ');
  });
});
