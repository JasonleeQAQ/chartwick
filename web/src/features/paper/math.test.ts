import { describe, expect, it } from 'vitest';
import { autoType, endOf, exitKind, exitPrice, exitValue, levelsOf, pairable, pairAround, partnerOf, partOf, preview, sameExits, shiftOrder, tidyRequest, unitsFor, withExit } from './math';
import type { Facts, PaperAccount, PaperOrder } from './types';

const stock: Facts = { class: 'stock', currency: 'USD', tick: 0.01, point: 1, rate: 1 };
const nq: Facts = { class: 'future', currency: 'USD', tick: 0.25, point: 20, rate: 1 };

const account = (o: Partial<PaperAccount> = {}): PaperAccount =>
  ({
    settings: { leverage: { stock: 2, future: 20 }, commission: { type: 'percent', value: 0.1 }, slippage: 0, extended: false },
    positions: {},
    orders: [],
    figures: { equity: 1000, unrealized: 0, used: 0, available: 1000, orderMargin: 0, liquidation: {} },
    ...o,
  }) as PaperAccount;
const order = (o: Partial<PaperOrder>): PaperOrder => ({ id: 'o1', symbol: 'A', side: 'buy', type: 'limit', qty: 10, tif: 'gtc', status: 'working', createdAt: 0, ...o });

describe('paper maths', () => {
  it('chooses the type by the side of the market', () => {
    expect([autoType('buy', 9, 10), autoType('buy', 11, 10), autoType('sell', 11, 10), autoType('sell', 9, 10)]).toEqual(['limit', 'stop', 'limit', 'stop']);
  });

  it('turns every unit of an exit into a price and back', () => {
    for (const side of ['buy', 'sell'] as const) {
      for (const kind of ['tp', 'sl'] as const) {
        const b = { side, entry: 20000, qty: 2, facts: nq };
        for (const [unit, value] of [['ticks', 40], ['percent', 1], ['money', 400]] as const) {
          const p = exitPrice(kind, unit, value, b);
          expect(exitKind(side, 20000, p)).toBe(kind);
          expect(exitValue(kind, unit, p, b)).toBeCloseTo(value, 6);
        }
      }
    }
    expect(exitPrice('tp', 'money', 400, { side: 'buy', entry: 20000, qty: 2, facts: nq })).toBe(20010);
  });

  it('counts units from money and from risk', () => {
    const b = { entry: 50, stop: 48, equity: 10_000, facts: stock };
    expect(unitsFor('value', 1020, b)).toBe(20);
    expect(unitsFor('equity', 10, b)).toBe(20);
    expect(unitsFor('riskPct', 1, b)).toBe(50);
    expect(unitsFor('riskMoney', 101, b)).toBe(50);
    expect(unitsFor('riskPct', 1, { ...b, stop: undefined })).toBe(0);
    expect(unitsFor('value', 100, { ...b, facts: { ...stock, class: 'crypto' }, entry: 30_000 })).toBe(0.0033);
  });

  it('previews cost, risk and reward', () => {
    const p = preview(account(), stock, { symbol: 'A', side: 'buy', qty: 10, entry: 50, levels: [{ percent: 100, tp: 56, sl: 48 }] });
    expect(p).toMatchObject({ notional: 500, margin: 250, fee: 0.5, risk: 20, reward: 60, ratio: 3 });
    const held = account({ positions: { A: { symbol: 'A', qty: -10, avg: 50, openedAt: 0, fees: 0, realized: 0 } } });
    // A trailing stop risks its distance until it moves.
    const trailed = (unit: 'percent' | 'price' | 'ticks', value: number, side: 'buy' | 'sell' = 'buy') => preview(account(), stock, { symbol: 'A', side, qty: 10, entry: 50, levels: [{ percent: 50, trail: { unit, value } }] }).risk;
    expect([trailed('percent', 4), trailed('price', 2, 'sell'), trailed('ticks', 200)].map((v) => Number(v?.toFixed(6)))).toEqual([10, 10, 200 * stock.tick * 5]);
    expect(preview(held, stock, { symbol: 'A', side: 'buy', qty: 10, entry: 50 }).margin).toBe(0);
    expect(preview(held, stock, { symbol: 'A', side: 'buy', qty: 30, entry: 50 }).margin).toBe(250);
  });

  it('moves an order with its exits', () => {
    expect(shiftOrder(order({ limit: 50, levels: [{ percent: 100, tp: 55, sl: 48 }] }), 1.004, 0.01)).toEqual({ limit: 51, levels: [{ percent: 100, tp: 56, sl: 49 }] });
  });

  it('reads and edits the exits of a position', () => {
    const p = { symbol: 'A', qty: 10, avg: 50, openedAt: 0, fees: 0, realized: 0 };
    const a = account({
      positions: { A: p },
      orders: [order({ id: '2', side: 'sell', role: 'tp', group: 'g', limit: 55, qty: 5 }), order({ id: '3', side: 'sell', role: 'sl', group: 'g', type: 'stop', stop: 45, qty: 5 })],
    });
    expect(levelsOf(a, p)).toEqual([{ percent: 50, tp: 55, sl: 45 }]);
    expect(withExit([], 'tp', 60)).toEqual([{ percent: 100, tp: 60 }]);
    expect(withExit([{ percent: 50, tp: 1 }, { percent: 50 }], 'tp', 2)).toEqual([{ percent: 50, tp: 1 }, { percent: 50, tp: 2 }]);
    expect(withExit([{ percent: 100, trail: { value: 1, unit: 'price' }, tp: 3 }], 'sl', 2)).toEqual([{ percent: 100, tp: 3, sl: 2 }]);
  });

  it('ends weeks on Saturday and months on their last day', () => {
    const at = (y: number, m: number, d: number, h = 0): number => new Date(y, m - 1, d, h).getTime() / 1000;
    expect(endOf('week', at(2026, 12, 16, 10))).toBe(at(2026, 12, 19));
    expect(endOf('week', at(2026, 12, 19, 10))).toBe(at(2026, 12, 26));
    expect(endOf('month', at(2026, 12, 16, 10))).toBe(at(2027, 1, 1));
  });

  it('sends only what a type uses', () => {
    expect(tidyRequest({ symbol: 'A', side: 'buy', type: 'market', qty: 1, limit: 5, stop: 4, levels: [{ percent: 100 }] })).toEqual({ symbol: 'A', side: 'buy', type: 'market', qty: 1, tif: 'gtc' });
  });
});

describe('two entries of which one cancels the other', () => {
  it('are as far above the last price as below it', () => {
    expect(pairAround('breakout', 105, 100, 0.01)).toEqual({ buy: 105, sell: 95, type: 'stop' });
    expect(pairAround('breakout', 97.5, 100, 0.01)).toEqual({ buy: 102.5, sell: 97.5, type: 'stop' });
    expect(pairAround('range', 105, 100, 0.01)).toEqual({ buy: 95, sell: 105, type: 'limit' });
    expect(pairAround('range', 20010.1, 20000, 0.25)).toEqual({ buy: 19990, sell: 20010, type: 'limit' });
  });
  it('are not at the price itself, nor below zero', () => {
    expect(pairAround('range', 100, 100, 0.01)).toBeNull();
    expect(pairAround('range', 200, 100, 0.01)).toBeNull();
  });
  it('have their exits as far away, on their own side', () => {
    const levels = [{ percent: 100, tp: 115, sl: 100 }];
    expect(sameExits(levels, { side: 'buy', price: 105 }, { side: 'sell', price: 95 }, 0.01)).toEqual([{ percent: 100, tp: 85, sl: 100 }]);
    expect(sameExits(levels, { side: 'buy', price: 105 }, { side: 'buy', price: 95 }, 0.01)).toEqual([{ percent: 100, tp: 105, sl: 90 }]);
    expect(sameExits([{ percent: 50, trail: { value: 2, unit: 'percent' } }], { side: 'buy', price: 105 }, { side: 'sell', price: 95 }, 0.01)).toEqual([{ percent: 50, trail: { value: 2, unit: 'percent' } }]);
  });
  it('know each other; exits of a position are no pair', () => {
    const list = [order({ id: 'a', group: 'g' }), order({ id: 'b', group: 'g' }), order({ id: 'c' }), order({ id: 'd', symbol: 'B' }), order({ id: 'e', role: 'tp', group: 'x' }), order({ id: 'f', role: 'sl', group: 'x' }), order({ id: 'g', type: 'market' })];
    const a = account({ orders: list });
    expect(partnerOf(a, list[0])?.id).toBe('b');
    expect([partnerOf(a, list[2]), partnerOf(a, list[4])]).toEqual([undefined, undefined]);
    expect(pairable(a, list[0]).map((o) => o.id)).toEqual(['c']);
    expect(pairable(a, list[2]).map((o) => o.id)).toEqual(['a', 'b']);
    expect([...pairable(a, list[4]), ...pairable(a, list[6])]).toEqual([]);
  });
});

it('closes a part in whole shares, and never all or nothing', () => {
  expect([25, 50, 75].map((n) => partOf(1, n, 'stock'))).toEqual([0, 0, 0]);
  expect([25, 50, 75].map((n) => partOf(3, n, 'stock'))).toEqual([0, 1, 2]);
  expect(partOf(100, 25, undefined)).toBe(25);
  expect(partOf(0.3, 50, 'crypto')).toBe(0.15);
});
