// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import type { Fill, Payout } from '../paper/types';
import { txsOf } from './from-paper';
import { apply, byDay, inverse, readPortfolio, type Op } from './model';
import { feeOf, placed, sortOut } from './taken';
import type { Portfolio, Tx } from './types';

const at = (s: string): number => Date.parse(s) / 1000;
const fill = (id: number, side: 'buy' | 'sell', qty: number, price: number, t: string, more: Partial<Fill> = {}): Fill => ({ id, orderId: '', symbol: 'US:A', side, qty, price, fee: 1, pnl: 0, t: at(t), at: at(t), source: 'quote', ...more });
const payout = (ex: string, amount: number, more: Partial<Payout> = {}): Payout => ({ symbol: 'US:A', ex: at(`${ex}T05:00:00Z`), pay: 0, qty: 10, each: amount / 10, currency: 'USD', amount, t: at('2026-04-01T14:00:00Z'), ...more });
const account = { id: 'a1', start: 100000, currency: 'USD', createdAt: at('2026-03-01T00:00:00Z'), resetAt: 0 };
const fills = [fill(1, 'buy', 10, 100, '2026-03-02T15:00:00Z'), fill(2, 'sell', 15, 110, '2026-03-03T15:00:00Z', { closed: 10 }), fill(3, 'buy', 5, 90, '2026-03-04T15:00:00Z', { closed: 5 }), fill(4, 'buy', 5, 90, '2026-03-04T15:00:00Z')];
const come = (a: object = {}, list = fills, paid = [payout('2026-03-03', 2.5)]): Tx[] => txsOf({ ...account, ...a }, list, () => 'America/New_York', paid);
const p = (txs: Tx[]): Portfolio => ({ name: 'P', currency: 'USD', benchmark: '', cash: 'on', riskFree: 0, createdAt: 1, txs });
const of = (have: Tx[], list = come()): string[][] => ((s) => [s.fresh, s.known, s.covered].map((l) => l.map((x) => x.id.replace('paper-a1-1772323200-', ''))))(sortOut(have, list));
const all = ['start', `US:A-${at('2026-03-03T05:00:00Z')}-${at('2026-04-01T14:00:00Z')}`, '1-buy', '2-sell', '2-short', '3-cover', '4-buy'];
/** As the versions before took them over, or a file brings them: any name */
const unnamed = (list: Tx[]): Tx[] => list.map((x, i) => ({ ...x, id: `t${i}` }));

it('an account is taken over once, and only what came since is new', () => {
  expect(of([])).toEqual([all, [], []]);
  expect(of(come())).toEqual([[], all, []]);
  expect(of(come({}, fills.slice(0, 2), []))).toEqual([[all[1], '3-cover', '4-buy'], ['start', '1-buy', '2-sell', '2-short'], []]);
});

it('what was changed since is still what it was, and what was removed can come again', () => {
  const have = come().map((x) => (x.id.endsWith('1-buy') ? { ...x, date: '2026-03-05', qty: '12', price: '99', note: 'mine' } : x));
  expect(of(have)[0]).toEqual([]);
  expect(of(have.filter((x) => !x.id.endsWith('3-cover')))[0]).toEqual(['3-cover']);
});

it('entries without a name are known by their moment, by their numbers, and each stands for one', () => {
  expect(of(unnamed(come()))[0]).toEqual([]);
  // Two fills of one second: one of them is there, whatever its price is now.
  expect(of(unnamed(come({}, [fills[0], fills[3]])).map((x) => (x.type === 'buy' ? { ...x, price: '1' } : x)))[0]).toEqual(['2-sell', '2-short', '3-cover']);
  // By hand, without a moment
  const hand: Tx = { id: 'h', seq: 1, type: 'buy', date: '2026-03-02', symbol: 'US:A', qty: '10.0', price: '100.00' };
  expect(of([hand])[1]).toEqual(['1-buy']);
  expect(of([{ ...hand, price: '101' }, { ...hand, id: 'i', date: '2026-03-06' }, { ...hand, id: 'j', type: 'sell' }, { ...hand, id: 'k', symbol: 'US:B' }])[1]).toEqual([]);
  expect(sortOut([hand], come({}, [fills[0], { ...fills[0], id: 9 }])).known).toHaveLength(1);
});

it('a restored account is a copy with another name; another account that traded in the same second is none', () => {
  expect(of(come({ id: 'a2' }))[0]).toEqual([]);
  const other = come({ id: 'a2' }, [{ ...fills[0], qty: 11 }], []);
  expect(of(other)).toEqual([all.filter((x) => x !== 'start'), ['start'], []]);
});

it('a dividend that is there already in whatever way is not entered beside it', () => {
  const paid = (date: string, amount: string): Tx => ({ id: `d${date}`, seq: 1, type: 'dividend', date, symbol: 'US:A', amount });
  const list = come({}, fills.slice(0, 1), [payout('2026-01-05', 2), payout('2026-02-04', 2.1), payout('2026-03-03', 2.5)]);
  const days = (have: Tx[]): string[][] => ((s) => [s.known, s.covered].map((l) => l.map((x) => x.date)))(sortOut(have, list));
  expect(days([paid('2026-03-03', '2.5')])).toEqual([['2026-03-03'], []]);
  // Entered on the day of payment, before tax: the last one before it
  expect(days([paid('2026-02-20', '3')])).toEqual([[], ['2026-02-04']]);
  expect(days([paid('2026-03-20', '3'), paid('2026-02-20', '3')])).toEqual([[], ['2026-02-04', '2026-03-03']]);
  expect(days([paid('2025-12-20', '3'), paid('2026-06-20', '3'), { ...paid('2026-03-03', '2.5'), symbol: 'US:B' }])).toEqual([[], []]);
});

it('one step takes all of it back and nothing else, and it can be done again; done by two devices it is there once', () => {
  const own: Tx = { id: 'h', seq: 7, type: 'buy', date: '2026-03-03', symbol: 'US:A', qty: '1', price: '1' };
  const before = p([own]);
  const ops = placed(before, sortOut(before.txs, come()).fresh).map((tx): Op => ({ op: 'put', tx }));
  const after = apply(before, ops);
  expect(after.txs).toHaveLength(8);
  expect(apply(after, inverse(before, ops))).toEqual(before);
  expect(apply(after, ops).txs).toEqual(after.txs);
  // As it is stored and read again
  expect(readPortfolio(JSON.parse(JSON.stringify(after)))?.txs).toEqual(after.txs);
  // The dividend goes to who held when its day began: before the trades of the day that are there.
  expect([...after.txs].sort(byDay).filter((x) => x.date === '2026-03-03').map((x) => x.type)).toEqual(['dividend', 'buy', 'sell', 'short']);
});

it('a fee is in the currency of the symbol, as it is counted, and not in that of the account', () => {
  const facts = { 'US:A': { class: 'stock', currency: 'HKD', tick: 0.01, point: 1, rate: 0.125 } } as const;
  expect(txsOf({ ...account, facts }, [fills[0]], () => 'UTC')[1].fee).toBe('8');
  expect([feeOf(1, undefined), feeOf(1, 0), feeOf(1, 1)]).toEqual(['1', '1', '1']);
});
