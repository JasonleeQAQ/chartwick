// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import type { Fill } from '../paper/types';
import { slicesOf } from './breakdown';
import { txsOf } from './from-paper';
import { judge, namesOf } from './import';
import type { Row } from './live';
import { ready } from './offers';
import { extremes } from './performance';
import type { SymbolInfo } from '../../net/types';
import type { Offer, Tx } from './types';

const fill = (id: number, side: 'buy' | 'sell', qty: number, price: number, t: number, more: Partial<Fill> = {}): Fill => ({ id, orderId: '', symbol: 'US:A', side, qty, price, fee: 0, pnl: 0, t, at: t, source: 'quote', ...more });
const at = (s: string): number => Date.parse(s) / 1000;

it('fills of paper trading become transactions; one that turns a holding around becomes two', () => {
  const fills = [fill(2, 'sell', 15, 110, at('2026-03-03T01:30:00Z'), { closed: 10, fee: 1.5 }), fill(1, 'buy', 10, 100.1, at('2026-03-02T15:00:00Z'), { fee: 1 }), fill(3, 'buy', 5, 0.1 + 0.2, at('2026-03-03T15:00:00Z'), { closed: 5 })];
  const txs = txsOf({ start: 100000, currency: 'USD', createdAt: at('2026-03-05T00:00:00Z'), resetAt: 0 }, fills, () => 'America/New_York');
  expect(txs.map(({ id: _, seq: __, at: ___, ...x }) => x)).toEqual([
    { type: 'deposit', date: '2026-03-02', amount: '100000' },
    { type: 'buy', date: '2026-03-02', symbol: 'US:A', qty: '10', price: '100.1', fee: '1' },
    // Half past one in London is still the evening before in New York.
    { type: 'sell', date: '2026-03-02', symbol: 'US:A', qty: '10', price: '110', fee: '1.5' },
    { type: 'short', date: '2026-03-02', symbol: 'US:A', qty: '5', price: '110' },
    { type: 'cover', date: '2026-03-03', symbol: 'US:A', qty: '5', price: '0.3' },
  ]);
  expect(new Set(txs.map((x) => x.id)).size).toBe(5);
});

it('what comes after a split that is not entered waits for it', () => {
  const o = (symbol: string, kind: Offer['kind'], date: string): Offer => ({ key: `${symbol}${date}`, kind, symbol, date, held: '1', short: false });
  const list = [o('US:A', 'dividend', '2025-06-01'), o('US:A', 'split', '2025-08-31'), o('US:A', 'dividend', '2025-09-01'), o('US:B', 'dividend', '2025-09-01')];
  expect(ready(list).map((x) => x.key)).toEqual(['US:A2025-06-01', 'US:A2025-08-31', 'US:B2025-09-01']);
});

const row = (symbol: string, value: number | null, totalPart: number | null = null, qty = '1'): Row => ({ h: { symbol, qty }, value, totalPart }) as unknown as Row;

it('a breakdown adds up, whatever has no colour of its own is one part', () => {
  const rows = [...Array.from({ length: 12 }, (_, i) => row(`US:S${i}`, 100 - i)), row('US:NONE', null), row('US:GONE', 50, null, '0')];
  const list = slicesOf(rows, 30, (x) => x.h.symbol, 'Cash', (n) => `${n} others`);
  expect(list).toHaveLength(8);
  expect(list[7]).toMatchObject({ id: 'rest', name: '6 others' });
  expect(list.reduce((n, s) => n + s.value, 0)).toBe(rows.slice(0, 12).reduce((n, x) => n + (x.value ?? 0), 0) + 30);
  expect(list[7].symbols).toHaveLength(5);
});

it('best and worst holding are not the same one', () => {
  expect(extremes([row('US:A', 1, 0.1)])).toMatchObject({ best: { h: { symbol: 'US:A' } }, worst: null });
  expect(extremes([row('US:A', 1, 0.1), row('US:B', 1, -0.2), row('US:C', 1, null)])).toMatchObject({ best: { h: { symbol: 'US:A' } }, worst: { h: { symbol: 'US:B' } } });
});

it('a stock without its exchange, as brokers write it, is found; a word that is none is not', () => {
  expect([namesOf('0700.HK'), namesOf('600519.SS'), namesOf('000001'), namesOf('00700'), namesOf('BRK/B'), namesOf('US:AAPL')]).toEqual([['HKEX:00700'], ['SSE:600519'], ['SZSE:000001'], ['HKEX:00700'], ['BRK/B', 'US:BRK.B'], ['US:AAPL']]);
  const known: Record<string, Partial<SymbolInfo>> = { AAPL: { symbol: 'AAPL', kind: 'crypto', unlisted: true }, 'US:AAPL': { symbol: 'US:AAPL', kind: 'stock' }, 'US:NOPE': { symbol: 'US:NOPE', kind: 'stock', unlisted: true }, BTCUSD: { symbol: 'BITSTAMP:BTCUSD', kind: 'crypto', currency: 'USD' } };
  const of = (symbol: string): { line: number; tx: Tx; portfolio: string; settings: string } => ({ line: 1, tx: { id: symbol, type: 'buy', date: '2026-01-05', seq: 1, symbol, qty: '1', price: '1' }, portfolio: '', settings: '' });
  const out = judge(['AAPL', 'NOPE', 'BTCUSD', 'US:NOPE'].map(of), (s) => known[s] as SymbolInfo | undefined);
  expect(out.good.map((e) => e.tx.symbol)).toEqual(['US:AAPL', 'BITSTAMP:BTCUSD', 'US:NOPE']);
  expect([out.bad.map((e) => e.why?.value), out.unlisted]).toEqual([['NOPE'], ['US:NOPE']]);
});
