import { describe, expect, it } from 'vitest';
import type { AlertCondition, AlertItem, AlertOperand } from '../../net/types';
import { alertName, alertSummary, conditionText, deliveryText, expiryText, firedNote, isPast, lineTitle, momentOf, nearestLevel, span, timeText, toInput, triggerText } from './format';

const value = (v: number): AlertOperand => ({ type: 'value', value: v });
const crossing: AlertCondition = { left: { type: 'price' }, op: 'crossing', right: value(7123.45) };
const rsi: AlertOperand = { type: 'plot', indicatorId: 'lib:rsi', plot: 0, plotTitle: 'RSI' };
const price: AlertItem = {
  id: 'a1',
  type: 'price',
  status: 'active',
  name: '',
  symbol: 'TVC:SPX',
  conditions: [crossing],
  trigger: 'once',
  message: '',
  notify: { popup: true },
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
  armedAt: 1,
};

describe('alert texts', () => {
  it('puts conditions in words', () => {
    expect(conditionText(crossing)).toBe('Crossing 7,123.45');
    expect(conditionText({ left: rsi, op: 'greater', right: value(70), tf: '1h' })).toMatch(/RSI Greater Than 70(\.00)? \(1h\)$/);
    expect(conditionText({ left: { type: 'price' }, op: 'moving_up_pct', right: value(5), bars: 10 })).toMatch(/^Moving Up 5(\.00)?% in 10 bars$/);
    expect(conditionText({ left: { type: 'price' }, op: 'moving_pct', right: value(5), bars: 1 })).toMatch(/^Moving Up or Down 5(\.00)?% in 1 bar/);
    expect(conditionText({ left: { type: 'price' }, op: 'entering', right: value(1), right2: value(2) })).toMatch(/^Entering Channel 1(\.00)? – 2(\.00)?$/);
  });

  it('joins several and prefers the name', () => {
    const two = { ...price, conditions: [crossing, { ...crossing, op: 'less' as const, right: value(8) }] };
    expect(alertSummary(two)).toMatch(/^Crossing 7,123\.45 and Less Than 8/);
    expect(alertName(price)).toBe('SPX Crossing 7,123.45');
    expect(alertName({ ...price, name: 'mine' })).toBe('mine');
  });

  it('marks the direction at the line and shortens long names', () => {
    expect(lineTitle(price, crossing)).toBe('↕ Crossing');
    expect(lineTitle({ ...price, name: 'x'.repeat(40) }, { ...crossing, op: 'crossing_up' })).toBe(`↑ ${'x'.repeat(25)}…`);
    expect(lineTitle(price, { ...crossing, op: 'less' })).toBe('↓ Less Than');
  });

  it('tells how long an alert still runs', () => {
    expect(span(3 * 86400 + 4 * 3600 + 5)).toBe('3 d 4 h');
    expect(span(720)).toBe('12 min');
    expect(span(-3)).toBe('0 s');
    expect(expiryText({ status: 'active', conditions: [] }, 0)).toBe('No expiration');
    expect(expiryText({ status: 'active', conditions: [], expiresAt: 7300 }, 100)).toBe('2 h left');
    expect(triggerText({ trigger: 'every', cooldownSec: 60 })).toBe('Every time, 60 s apart');
  });

  it('finds the nearest price it waits for', () => {
    const channel = { ...price, conditions: [{ left: { type: 'price' as const }, op: 'entering' as const, right: value(10), right2: value(20) }] };
    expect(nearestLevel(channel, 17)).toBe(20);
    expect(nearestLevel({ ...price, conditions: [{ left: rsi, op: 'crossing', right: value(70) }] }, 17)).toBeNull();
  });

  it('explains what became of a webhook', () => {
    expect(deliveryText({ status: 'ok', code: 204 } as never)).toBe('Webhook sent (204)');
    expect(deliveryText({ status: 'failed', error: 'http_status', code: 500 } as never)).toBe('Webhook failed: HTTP 500');
    expect(deliveryText({ status: 'failed', error: 'timeout' } as never)).toBe('Webhook failed: no answer in time');
  });

  it('writes a time as on the axis, with the zone where it is another', () => {
    const at = Date.UTC(2026, 11, 16, 16, 30) / 1000;
    expect(timeText(at, 'America/New_York')).toBe('2026-12-16 11:30 (New York)');
    const timed = { ...price, conditions: [{ left: { type: 'time' as const }, op: 'reaches' as const, right: { type: 'time' as const, at } }] };
    expect(conditionText(timed.conditions[0])).toBe(`Time reaches ${timeText(at)}`);
    expect(momentOf(timed)).toBe(at);
    expect(momentOf(price)).toBeNull();
    expect(expiryText(timed, at - 7200)).toBe('in 2 h');
    expect(expiryText(timed, at)).toBe('the time is over');
    expect([isPast({ conditions: [{ ...timed.conditions[0], right: { type: 'time', at: 5 } }] }), isPast(price)]).toEqual([true, false]);
    const line = { type: 'drawing' as const, drawing: { shape: 'time' as const, points: [{ t: at, p: 3 }] } };
    expect(conditionText({ ...timed.conditions[0], right: line })).toBe(`Time reaches ${timeText(at)} (Vertical line)`);
  });

  it('names the three prices of a position and which was reached', () => {
    const plan: AlertCondition = { left: { type: 'price' }, op: 'crossing', right: { type: 'drawing', drawing: { shape: 'plan', points: [100, 110, 95].map((p) => ({ t: 1, p })) } } };
    expect(conditionText(plan)).toMatch(/^Crossing entry 100(\.00)?, target 110(\.00)? or stop 95(\.00)?$/);
    expect(nearestLevel({ ...price, conditions: [plan] }, 108)).toBe(110);
    expect(firedNote({ parts: ['stop'], firedAt: 1 } as never)).toHaveLength(1);
    expect(firedNote({ dueAt: 100, firedAt: 160 } as never)).toEqual([]);
    expect(firedNote({ dueAt: 100, firedAt: 7300 } as never)[0]).toContain('2 h');
  });

  it('names any level of a Fibonacci drawing, the nearest one and which was reached', () => {
    const drawing = { shape: 'levels' as const, points: [{ t: 1, p: 100 }, { t: 2, p: 200 }], level: 0.618, levels: [0, 0.5, 1] };
    const any: AlertCondition = { left: { type: 'price' }, op: 'crossing', right: { type: 'drawing', drawing } };
    expect(conditionText(any)).toBe('Crossing any Fibonacci level');
    expect(conditionText({ ...any, right: { type: 'drawing', drawing: { ...drawing, levels: undefined } } })).toContain('0.618');
    expect([190, 160, 90].map((p) => nearestLevel({ ...price, conditions: [any] }, p))).toEqual([200, 150, 100]);
    expect(firedNote({ parts: ['0.5', '1'], firedAt: 1 } as never)[0]).toMatch(/Fibonacci level 0\.5.*Fibonacci level 1/);
  });

  it('sends no server fields back', () => {
    for (const k of ['id', 'createdAt', 'status', 'type']) expect(toInput(price)).not.toHaveProperty(k);
  });
});
