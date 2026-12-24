// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import type { Fill, Payout } from '../paper/types';
import { tradeFor } from './adjust';
import { gainsOf, slicesOf } from './breakdown';
import { txsOf } from './from-paper';
import { judge, namesOf } from './import';
import type { Row } from './live';
import { decimal, isNumber } from './model';
import { ready } from './offers';
import { extremes } from './performance';
import type { SymbolInfo } from '../../net/types';
import type { Offer, Tx } from './types';
import { comingOf, companiesOf } from './upcoming';
import type { Corporate } from '../../panels/details/api';

const fill = (id: number, side: 'buy' | 'sell', qty: number, price: number, t: number, more: Partial<Fill> = {}): Fill => ({ id, orderId: '', symbol: 'US:A', side, qty, price, fee: 0, pnl: 0, t, at: t, source: 'quote', ...more });
const at = (s: string): number => Date.parse(s) / 1000;

it('fills of paper trading become transactions; one that turns a holding around becomes two', () => {
  const fills = [fill(2, 'sell', 15, 110, at('2026-03-03T01:30:00Z'), { closed: 10, fee: 1.5 }), fill(1, 'buy', 10, 100.1, at('2026-03-02T15:00:00Z'), { fee: 1 }), fill(3, 'buy', 5, 0.1 + 0.2, at('2026-03-03T15:00:00Z'), { closed: 5 })];
  const txs = txsOf({ id: 'a1', start: 100000, currency: 'USD', createdAt: at('2026-03-05T00:00:00Z'), resetAt: 0 }, fills, () => 'America/New_York');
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

it('dividends of paper trading come before the trades of their ex-date, those a short position paid without a sign', () => {
  const day = (s: string): number => at(`${s}T05:00:00Z`);
  const paid = (ex: string, qty: number, amount: number): Payout => ({ symbol: 'US:A', ex: day(ex), pay: day('2026-03-20'), qty, each: 0.25, currency: 'USD', amount });
  const fills = [fill(1, 'sell', 10, 100, at('2026-03-02T15:00:00Z')), fill(2, 'buy', 10, 100, at('2026-03-04T15:00:00Z'), { closed: 10 })];
  const txs = txsOf({ id: 'a1', start: 1000, currency: 'EUR', createdAt: at('2026-03-01T00:00:00Z'), resetAt: 0 }, fills, () => 'America/New_York', [paid('2026-03-04', -10, -2.13)]);
  const order = [...txs].sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq);
  expect(order.map((x) => [x.type, x.date, x.amount])).toEqual([
    ['deposit', '2026-03-01', '1000'],
    ['short', '2026-03-02', undefined],
    ['dividend', '2026-03-04', '2.13'],
    ['cover', '2026-03-04', undefined],
  ]);
});

it('what comes after a split that is not entered waits for it', () => {
  const o = (symbol: string, kind: Offer['kind'], date: string): Offer => ({ key: `${symbol}${date}`, kind, symbol, date, held: '1', short: false });
  const list = [o('US:A', 'dividend', '2025-06-01'), o('US:A', 'split', '2025-08-31'), o('US:A', 'dividend', '2025-09-01'), o('US:B', 'dividend', '2025-09-01')];
  expect(ready(list).map((x) => x.key)).toEqual(['US:A2025-06-01', 'US:A2025-08-31', 'US:B2025-09-01']);
});

const row = (symbol: string, value: number | null, totalPart: number | null = null, qty = '1'): Row => ({ h: { symbol, qty }, value, totalPart }) as unknown as Row;

it('a quantity that is set becomes the trade in between', () => {
  const at = (qty: string, held: string, short = false): unknown => ((x) => x && [x.type, x.qty, x.price])(tradeFor({ symbol: 'US:A', short, qty }, held, 101.1, '2026-03-12'));
  expect(at('10', '15.5')).toEqual(['buy', '5.5', '101.1']);
  expect(at('0.3', '0.1')).toEqual(['sell', '0.2', '101.1']);
  expect(at('1.0000000001', '0')).toEqual(['sell', '1.0000000001', '101.1']);
  expect([at('0', '4'), at('0', '4', true), at('4', '1', true)]).toEqual([['buy', '4', '101.1'], ['short', '4', '101.1'], ['cover', '3', '101.1']]);
  expect(at('10', '10.0')).toBeNull();
});

it('what is worked out below a millionth is written in digits, which the page and the server read', () => {
  const x = tradeFor({ symbol: 'BITSTAMP:SHIBUSD', short: false, qty: '1' }, '1.00000012', 0.00000041, '2026-03-12');
  expect(x).toMatchObject({ type: 'buy', qty: '0.00000012', price: '0.00000041' });
  expect([x?.qty, x?.price].map(isNumber)).toEqual([true, true]);
  expect([1.2e-7, 1e-10, 0, 100, 1200.5, 0.1 + 0.2, 123456789012].map((n) => decimal(n))).toEqual(['0.00000012', '0.0000000001', '0', '100', '1200.5', '0.3', '123456789012']);
});

it('what is ahead of the holdings: a dividend is for who held before its ex-date', () => {
  const x = (symbol: string, qty: string, more: object = {}): Row => ({ h: { symbol, qty, kind: 'stock', currency: 'USD', rate: 0.5, short: false, last: '2026-01-05', ...more }, value: 1 }) as unknown as Row;
  const buy = (symbol: string, date: string, qty: string, type: Tx['type'] = 'buy'): Tx => ({ id: symbol + date, seq: 1, type, date, symbol, qty, price: '1' });
  const txs = [buy('US:A', '2026-01-05', '10'), buy('US:A', '2026-03-09', '5'), buy('US:B', '2026-01-05', '4', 'short'), buy('US:C', '2026-01-05', '3'), buy('US:C', '2026-03-10', '3', 'sell')];
  const events = {
    'US:A': [{ kind: 'dividend', date: '2026-03-09', paid: '2026-03-20', amount: 0.4, currency: 'USD' }, { kind: 'earnings', date: '2026-01-30', eps: 1 }, { kind: 'earnings', date: '2026-07-30', expected: true }, { kind: 'earnings', date: '2026-04-30', expected: true, forecast: 1.2 }],
    'US:B': [{ kind: 'dividend', date: '2026-03-16', paid: '2026-03-20', amount: 1, currency: 'USD' }],
    'US:C': [{ kind: 'dividend', date: '2026-03-10', paid: '2026-03-31', amount: 2, currency: 'EUR' }, { kind: 'earnings', date: '2026-04-01' }],
  } as unknown as Record<string, Corporate['events']>;
  const rows = [x('US:A', '15'), x('US:B', '4', { short: true }), x('US:C', '0', { last: '2026-03-10' }), x('US:D', '0'), x('BITSTAMP:BTCUSD', '1', { kind: 'crypto' })];
  expect(companiesOf(rows, '2026-03-12')).toEqual(['US:A', 'US:B', 'US:C']);
  expect(comingOf({ txs }, rows, (s) => ({ status: 'ok', events: events[s] }), '2026-03-12').map((e) => [e.date, e.symbol, e.what, e.qty, e.amount, e.guessed])).toEqual([
    ['2026-03-16', 'US:B', 'ex', 4, null, false],
    ['2026-03-20', 'US:A', 'paid', 10, 2, false],
    ['2026-03-20', 'US:B', 'paid', 4, -2, false],
    // Sold on the ex-date itself: it is still paid. In another currency than the shares its worth is not known here.
    ['2026-03-31', 'US:C', 'paid', 3, null, false],
    ['2026-04-30', 'US:A', 'earnings', 15, null, true],
  ]);
});

it('a dividend without a day of payment has its amount on the ex-date, and one too far ahead leaves the row before it alone', () => {
  const x = { h: { symbol: 'US:A', qty: '10', kind: 'stock', currency: 'USD', rate: 1, short: false, last: '2026-01-05' }, value: 1 } as unknown as Row;
  const of = (...events: object[]): unknown => comingOf({ txs: [] }, [x], () => ({ status: 'ok', events }) as unknown as Corporate, '2026-03-12').map((e) => [e.date, e.what, e.amount]);
  const far = { kind: 'dividend', date: '2027-06-01', amount: 7, currency: 'USD' };
  expect(of(far)).toEqual([]);
  expect(of({ kind: 'earnings', date: '2026-12-30', expected: true }, far)).toEqual([['2026-12-30', 'earnings', null]]);
  expect(of({ kind: 'dividend', date: '2026-05-01', amount: 0.5, currency: 'USD' }, far)).toEqual([['2026-05-01', 'ex', 5]]);
});

it('gains are put together by group, the most first, with what was sold', () => {
  const x = (symbol: string, currency: string, total: number | null, put: number, qty = '1'): Row => ({ h: { symbol, qty, currency, in: put }, total }) as unknown as Row;
  const rows = [x('US:A', 'USD', -50, 200), x('US:B', 'USD', 20, 100, '0'), x('HK:C', 'HKD', 30, 0, '0'), x('US:D', 'USD', null, 100)];
  expect(gainsOf(rows, (r) => r.h.symbol)).toEqual([
    { name: 'HK:C', gain: 30, part: null, symbols: ['HK:C'], sold: true },
    { name: 'US:B', gain: 20, part: 0.2, symbols: ['US:B'], sold: true },
    { name: 'US:A', gain: -50, part: -0.25, symbols: ['US:A'], sold: false },
  ]);
  expect(gainsOf(rows, (r) => r.h.currency)[1]).toEqual({ name: 'USD', gain: -30, part: -0.1, symbols: ['US:A', 'US:B'], sold: false });
});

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
