import { describe, expect, it } from 'vitest';
import type { AlertCondition, AlertItem } from '../../net/types';
import { draftOf, opsFor, problemOf, settle, sourceKey } from './draft';
import { printOperand, tellsBought, usual } from './footprint';
import { alertSummary, movingText, nearestLevel } from './format';

const alert = (conditions: AlertCondition[], more: Partial<AlertItem> = {}): AlertItem => ({
  id: 'a', type: 'drawing', status: 'active', name: '', symbol: 'BTCUSDT', tf: '5m', conditions, trigger: 'once', message: '', notify: { popup: true }, enabled: true, createdAt: 1, updatedAt: 1, armedAt: 1, ...more,
});

describe('alerts on the footprint', () => {
  it('are for symbols whose exchange says what was bought', () => {
    expect(['BTCUSDT', 'BTCUSDT.P', '1000PEPEUSDT'].every(tellsBought)).toBe(true);
    expect(['US:SPY', 'BITSTAMP:BTCUSD', 'TVC:SPX', 'BTCUSDT/ETHUSDT', ''].some(tellsBought)).toBe(false);
  });
  it('say by themselves when something new comes', () => {
    const c = settle({ left: printOperand('buyStack'), op: 'crossing', right: { type: 'value', value: 1 }, tf: '1h' }, 5);
    expect(c).toEqual({ left: printOperand('buyStack'), op: 'fires' });
    expect(opsFor(c)).toEqual(['fires']);
    expect(alertSummary({ conditions: [c] })).toBe('Stacked buy imbalance');
  });
  it('compare a number with a value alone', () => {
    const c = settle({ left: printOperand('delta'), op: 'crossing_up', right: { type: 'price' } }, 120);
    expect(c).toEqual({ left: printOperand('delta'), op: 'crossing_up', right: { type: 'value', value: 120 } });
    expect(opsFor(c)).toContain('moving_up');
  });
  it('have prices only the price can reach', () => {
    const poc = printOperand('poc', { back: 1 });
    expect(settle({ left: { type: 'price' }, op: 'crossing', right: poc }, 5).right).toEqual(poc);
    expect(settle({ left: { type: 'plot', indicatorId: 'rsi', plot: 0 }, op: 'crossing', right: poc }, 5).right).toEqual({ type: 'value', value: 5 });
    expect(settle({ left: poc, op: 'crossing', right: { type: 'value', value: 5 } }, 5).left.inputs?.figure).toBe('delta');
    expect(sourceKey(poc)).not.toBe(sourceKey(printOperand('delta')));
  });
  it('begin with what bars usually have', () => {
    const bars = [{ volume: 100, buy: 60 }, { volume: 100, buy: 20 }, { volume: 900, buy: 900 }];
    expect(usual('delta', bars)).toBe(40);
    expect(usual('bought', bars)).toBe(40);
    expect(usual('sold', bars)).toBe(60);
    expect(usual('delta', [{ volume: 5 }, { volume: 5 }])).toBe(0);
  });
});

describe('where a line is now', () => {
  const line = { type: 'drawing' as const, drawing: { shape: 'line' as const, points: [{ t: 1, p: 1 }, { t: 2, p: 2 }] } };
  it('is what the server says of it', () => {
    const a = alert([{ left: { type: 'price' }, op: 'crossing', right: line }], { now: [{ left: 100, right: 110, t: 5 }] });
    expect(nearestLevel(a, 100)).toBe(110);
    expect(movingText(a)).toMatch(/ at 110/);
  });
  it('is both edges of a channel', () => {
    const a = alert([{ left: { type: 'price' }, op: 'entering', right: line }], { now: [{ right: 110, right2: 120 }] });
    expect(nearestLevel(a, 119)).toBe(120);
    expect(movingText(a)).toMatch(/110.*–120/);
  });
  it('is not said of fixed values, or while it is not known', () => {
    expect(movingText(alert([{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: 5 } }]))).toBe('');
    expect(movingText(alert([{ left: { type: 'price' }, op: 'crossing', right: line }]))).toBe('');
  });
  it('tells the value of an indicator', () => {
    const a = alert([{ left: { type: 'plot', indicatorId: 'rsi', plot: 0, plotTitle: 'RSI' }, op: 'crossing', right: { type: 'value', value: 70 } }], { now: [{ left: 63.2, right: 70 }] });
    expect(movingText(a)).toBe('rsi: RSI at 63.20');
    expect(nearestLevel(a, 100)).toBeNull();
  });
});

it('no alert is made on a line that is over', () => {
  const d = draftOf(alert([{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: 5 } }]));
  expect(problemOf(d, 10, false, true)).toBe('alert.err.ended');
  expect(problemOf(d, 10, true, true)).toBeNull();
  expect(problemOf(d, 10, false, false)).toBeNull();
});
