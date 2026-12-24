import { describe, expect, it } from 'vitest';
import { toCsv, toTabs } from './csv';
import { errorText } from './format';
import { clearOf, labelPlaces, lineItems } from './items';
import { sizeOf } from './math';
import type { PaperAccount, PaperOrder } from './types';

const order = (o: Partial<PaperOrder>): PaperOrder => ({ id: 'o1', symbol: 'A', side: 'buy', type: 'limit', qty: 10, tif: 'gtc', status: 'working', createdAt: 0, ...o });
const both = { orders: true, positions: true };

describe('lines of an account', () => {
  const a = {
    positions: { A: { symbol: 'A', qty: -3, avg: 50, openedAt: 0, fees: 0, realized: 0 } },
    orders: [
      order({ limit: 40, levels: [{ percent: 50, tp: 45, sl: 38 }, { percent: 50, tp: 47 }] }),
      order({ id: 'o2', type: 'stop_limit', stop: 60, limit: 61 }),
      order({ id: 'o3', type: 'stop_limit', stop: 60, limit: 61, triggered: true }),
      order({ id: 'o4', symbol: 'B', limit: 1 }),
      order({ id: 'o5', type: 'market' }),
    ],
  } as unknown as PaperAccount;

  it('has one for the position, every price of an order and every exit', () => {
    expect(lineItems(a, 'A', both).map((l) => [l.key, l.price])).toEqual([
      ['position', 50],
      ['o1', 40],
      ['o1:tp0', 45],
      ['o1:sl0', 38],
      ['o1:tp1', 47],
      ['o2', 60],
      ['o2:limit', 61],
      ['o3', 61],
    ]);
  });
  it('leaves out what is switched off', () => {
    expect(lineItems(a, 'A', { orders: false, positions: true })).toHaveLength(1);
    expect(lineItems(a, 'B', both).map((l) => l.key)).toEqual(['o4']);
  });
});

describe('labels where the legend and the buttons lie over the chart', () => {
  it('go below what covers them, and the next one makes room', () => {
    expect(clearOf([50, 60], 400, 20, [[0, 80]])).toEqual([91, 112]);
    expect(clearOf([90, null, 200], 400, 20, [[0, 80]])).toEqual([90, null, 200]);
  });
  it('pass two blocks one after the other, and stay where there is no room', () => {
    expect(clearOf([40], 400, 20, [[70, 120], [30, 60]])).toEqual([131]);
    expect(clearOf([90], 100, 20, [[80, 99]])).toEqual([90]);
  });
});

describe('bars of a replay for the engine', () => {
  it('end before the next one begins', () => {
    const day = 86_400;
    expect(sizeOf([{ t: 0 }], day, 3 * day)).toBe(day);
    // Summer time begins: the next session opens an hour early.
    expect(sizeOf([{ t: 0 }], day, day - 3600)).toBe(day - 3600);
    expect(sizeOf([{ t: 0 }, { t: 100 }, { t: 160 }], 100, 400)).toBe(60);
  });
});

describe('texts', () => {
  it('quotes CSV cells and defuses formulas', () => {
    expect(toCsv(['a', 'b'], [['x,"y"', -1.5], ['=1+1', null], ['-2.50 USD', '-1+A1']])).toBe('\uFEFFa,b\r\n"x,""y""",-1.5\r\n\'=1+1,\r\n-2.50 USD,\'-1+A1\r\n');
  });
  it('nor does it when a row is copied and pasted', () => {
    expect(toTabs(['=HYPERLINK("x")', ' @SUM(1)', 'a\tb\n=1', '+cmd|x', '-1+A1', null, -1.5])).toBe('\'=HYPERLINK("x")\t\' @SUM(1)\ta b =1\t\'+cmd|x\t\'-1+A1\t\t-1.5');
    expect(toTabs(['+1.25%', '-1.2B', '-3.4亿', '-2.50 USD', '—'])).toBe('+1.25%\t-1.2B\t-3.4亿\t-2.50 USD\t—');
  });
  it('says the reasons of the server in words', () => {
    expect(errorText(new Error('invalid request: bracket_on_wrong_side'))).toBe('Take profit or stop loss is on the wrong side of the price');
    expect(errorText(new Error('boom'))).toBe('boom');
  });
});

describe('labels of lines', () => {
  it('stay inside the pane, and are hidden with their line', () => {
    expect(labelPlaces([-1, 4, 100, 198, 201], 200, 22, null)).toEqual([null, 11, 100, 189, null]);
  });
  it('keep off each other, at the edges too', () => {
    expect(labelPlaces([4, 6, 100], 200, 22, 2)).toEqual([11, 35, 100]);
    expect(labelPlaces([100, 180, 190, 198], 200, 22, 2)).toEqual([100, 141, 165, 189]);
  });
});
