import { describe, expect, it } from 'vitest';
import { apply, byDay, heldAt, inverse, lacking, only, readNumber, readPortfolio, readRatio, type Op } from './model';
import type { Portfolio, Tx } from './types';

export const buy = (id: string, more: Partial<Tx> = {}): Tx => ({ id, type: 'buy', date: '2025-03-14', seq: 1, symbol: 'US:AAPL', qty: '10', price: '172.35', ...more });
const of = (...txs: Tx[]): Portfolio => ({ name: 'A', currency: 'USD', benchmark: 'TVC:SPX', cash: 'auto', riskFree: 0, createdAt: 1, txs });

describe('changes', () => {
  it('what is undone is what there was', () => {
    const p = { ...of(buy('a', { note: 'x' }), buy('b')), skip: ['k1'] };
    const ops: Op[] = [
      { op: 'put', tx: buy('c') },
      { op: 'edit', id: 'a', patch: { qty: '5', note: undefined, fee: '1' }, was: p.txs[0] },
      { op: 'drop', was: p.txs[1] },
      { op: 'meta', patch: { name: 'B' } },
      { op: 'skip', keys: ['k1', 'k2'], on: true },
    ];
    const next = apply(p, ops);
    expect(next.txs.map((x) => x.id)).toEqual(['a', 'c']);
    expect(next.txs[0]).toEqual(buy('a', { qty: '5', fee: '1' }));
    expect(next.skip).toEqual(['k1', 'k2']);
    const back = apply(next, inverse(p, ops));
    expect({ ...back, txs: back.txs.slice().sort((a, b) => a.id.localeCompare(b.id)) }).toEqual(p);
    expect(inverse(p, [{ op: 'put', tx: buy('a') }, { op: 'skip', keys: ['k1'], on: true }])).toEqual([]);
  });

  it('done twice is done once, and an edit brings back what another tab removed', () => {
    const p = of(buy('a'));
    const edit: Op = { op: 'edit', id: 'a', patch: { price: '1' }, was: buy('a') };
    expect(apply(p, [edit, edit])).toEqual(apply(p, [edit]));
    expect(apply(of(), [edit]).txs).toEqual([buy('a', { price: '1' })]);
    // One that another tab has changed is not removed.
    expect(apply(of(buy('a', { price: '2' })), [{ op: 'drop', was: buy('a') }]).txs).toHaveLength(1);
  });

  it('two tabs that change different fields of one entry both have their way', () => {
    const p = of(buy('a'));
    const one = apply(p, [{ op: 'edit', id: 'a', patch: { fee: '3' }, was: p.txs[0] }]);
    expect(apply(one, [{ op: 'edit', id: 'a', patch: { note: 'hello' }, was: p.txs[0] }]).txs[0]).toEqual(buy('a', { fee: '3', note: 'hello' }));
  });
});

it('numbers as people type them', () => {
  const list: Array<[string, string | null]> = [['1,234.50', '1234.5'], ['1 234', '1234'], ['.5', '0.5'], ['5.', '5'], ['１２', '12'], ['0010', '10'], ['1,5', null], ['-1', null], ['1e5', null], ['', null], ['0.00000000001', null], ['1.0000000000', '1'], ['1234567890123456', null]];
  for (const [x, want] of list) expect(readNumber(x), x).toBe(want);
  for (const [x, want] of [['1.234,50', '1234.5'], ['1,5', '1.5'], ['1.234', '1234'], ['12,345', '12.345']]) expect(readNumber(x, true), x).toBe(want);
  for (const [x, want] of [['4:1', '4:1'], ['4 for 1', '4:1'], ['1/10', '1:10'], ['3', '3:1'], ['1.5：1', '1.5:1'], ['0:1', null], ['x', null]] as const) expect(readRatio(x), x).toBe(want);
});

it('says which field is missing', () => {
  const today = '2026-12-16';
  expect(lacking(buy('a'), today)).toBeNull();
  expect(lacking(buy('a', { price: '0' }), today)).toBeNull();
  expect(lacking(buy('a', { qty: '0' }), today)).toBe('qty');
  expect(lacking(buy('a', { date: '2026-12-17' }), today)).toBe('date');
  expect(lacking(buy('a', { symbol: undefined }), today)).toBe('symbol');
  expect(lacking({ type: 'fee', date: today, amount: '1' }, today)).toBeNull();
  expect(lacking({ type: 'split', date: today, symbol: 'US:A', ratio: '4' }, today)).toBe('ratio');
  expect(only({ ...buy('a'), type: 'deposit', amount: '5', note: ' ' })).toEqual({ id: 'a', type: 'deposit', date: '2025-03-14', seq: 1, amount: '5' });
});

it('what is held on a day', () => {
  const p = of(buy('a'), buy('b', { type: 'sell', qty: '4', seq: 2 }), buy('c', { type: 'split', date: '2025-04-01', ratio: '4:1' }), buy('d', { type: 'sell', date: '2025-05-01', qty: '100' }), buy('e', { type: 'short', qty: '3' }));
  expect(heldAt(p, 'US:AAPL', false, '2025-03-14')).toBe(6);
  expect(heldAt(p, 'US:AAPL', false, '2025-04-01')).toBe(24);
  expect(heldAt(p, 'US:AAPL', false, '2025-05-01')).toBe(0);
  expect(heldAt(p, 'US:AAPL', false, '2025-05-01', 'd')).toBe(24);
  expect(heldAt(p, 'US:AAPL', true, '2025-05-01')).toBe(12);
  expect(p.txs.slice().sort(byDay).map((x) => x.id)).toEqual(['a', 'e', 'b', 'c', 'd']);
});

it('reads what another version or a damaged file has left', () => {
  expect(readPortfolio([])).toBeNull();
  expect(readPortfolio({ name: 'x' })).toBeNull();
  const p = readPortfolio({ name: 5, currency: 'XXX', riskFree: 'a', txs: [null, { type: 'buy', date: 5 }, { id: 'a', seq: 2, type: 'later', date: '2025-01-01', extra: 1 }, { id: 'a', seq: 3 }], later: { kept: true } });
  expect(p).toMatchObject({ name: '?', currency: 'USD', benchmark: '', cash: 'auto', riskFree: 0, later: { kept: true } });
  expect(p?.txs.map((x) => x.id)).toEqual(['x1', 'a', "a'"]);
  expect(p?.txs[1]).toMatchObject({ type: 'later', extra: 1 });
});
