// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { setLang } from '../../core/i18n';
import type { AlertCondition, AlertNotify, AlertOp, AlertOperand } from '../../net/types';
import { againField, canStay } from './again';
import { conditionRows, type ConditionHost } from './condition';
import type { Draft } from './draft';
import { crossesAtOpen } from './volume-hint';

const value = (v: number): AlertOperand => ({ type: 'value', value: v });
const draft = (c: AlertCondition, more: Partial<Draft> = {}): Draft => ({
  symbol: 'US:SPY', watchlist: '', tf: '1D', session: '', adj: '', conditions: [c], trigger: 'once', cooldown: 60, expiresAt: 0, name: '', message: '', notify: { popup: true }, ...more,
});
const level = (op: AlertOp = 'crossing'): AlertCondition => ({ left: { type: 'price' }, op, right: value(100) });
const said = (el: HTMLElement | null): string | null | undefined => el?.querySelector('[data-hint="again"]')?.textContent;

afterEach(() => setLang('en'));

describe('what becomes of an alert that fires once in a quiet time', () => {
  it('is asked only where it can happen', () => {
    const field = (d: Draft, quiet = true): HTMLElement | null => againField(d, quiet, () => undefined);
    expect(field(draft(level()))).not.toBeNull();
    expect(field(draft(level()), false)).toBeNull();
    expect(field(draft(level(), { notify: { popup: true, again: true } }), false)).not.toBeNull();
    expect(field(draft(level(), { notify: { popup: true, loud: true } }))).toBeNull();
    expect(field(draft(level(), { trigger: 'once_per_bar' }))).toBeNull();
  });

  it('means nothing for a moment, a story, a report and a position', () => {
    const one = (left: AlertOperand, op: AlertOp, right?: AlertOperand): boolean => canStay(draft({ left, op, ...(right ? { right } : {}) }));
    expect(one({ type: 'time' }, 'reaches', { type: 'time', at: 1 })).toBe(false);
    expect(one({ type: 'event', event: { kind: 'story' } }, 'happens')).toBe(false);
    expect(one({ type: 'report', figure: 'eps' }, 'greater', value(1))).toBe(false);
    expect(one({ type: 'figure', figure: 'pe' }, 'greater', value(1))).toBe(true);
    const plan = { type: 'drawing', drawing: { id: 'p', shape: 'plan', points: [{ t: 1, p: 1 }] } } as unknown as AlertOperand;
    expect(one({ type: 'price' }, 'crossing', plan)).toBe(false);
  });

  it('says plainly what happens, in both languages', () => {
    const on = { popup: true, again: true };
    expect(said(againField(draft(level()), true, () => undefined))).toMatch(/fires once and is over/);
    expect(said(againField(draft(level(), { notify: on }), true, () => undefined))).toMatch(/price crosses again/);
    expect(said(againField(draft(level('greater'), { notify: on }), true, () => undefined))).toMatch(/next price for which the condition holds/);
    setLang('zh');
    expect(said(againField(draft(level(), { notify: on }), true, () => undefined))).toMatch(/再次穿越/);
  });

  it('keeps the rest of what happens', () => {
    let got: AlertNotify | undefined;
    document.body.replaceChildren(againField(draft(level(), { notify: { popup: false, push: true } }), true, (n) => (got = n))!);
    document.querySelector('input')?.click();
    expect(got).toEqual({ popup: false, push: true, again: true });
  });
});

describe('volume that crosses a number', () => {
  const volume: AlertOperand = { type: 'plot', indicatorId: 'volume', plot: 0, plotTitle: 'Volume' };
  const c = (op: AlertOp, left = volume, right = value(5e6)): AlertCondition => ({ left, op, right });

  it('is told to do so with the first trade of a bar', () => {
    expect(crossesAtOpen(c('crossing'), 'once')).toBe(true);
    expect(crossesAtOpen(c('crossing_down'), 'every')).toBe(true);
    expect(crossesAtOpen(c('crossing', { type: 'footprint', inputs: { figure: 'bought' } }), 'once')).toBe(true);
    for (const x of [c('greater'), c('crossing_up'), c('crossing', { ...volume, plot: 1, plotTitle: 'Volume MA' }), c('crossing', { type: 'price' }), c('crossing', volume, { type: 'plot', indicatorId: 'volume', plot: 1, plotTitle: 'Volume MA' })]) expect(crossesAtOpen(x, 'once')).toBe(false);
    expect(crossesAtOpen(c('crossing'), 'once_per_bar_close')).toBe(false);
  });

  it('is changed to "greater than" with one press, at the same number', () => {
    let got: AlertCondition | undefined;
    const host = { change: (x: AlertCondition) => (got = x), facts: () => 'loading', count: () => 1, chart: null, sources: () => [], levels: () => null, price: () => 1, tf: () => '1h', trigger: () => 'once', many: () => false, sample: () => 'US:AAPL' } as unknown as ConditionHost;
    conditionRows(host, c('crossing'), 0).querySelector<HTMLElement>('[data-hint="volume"] button')?.click();
    expect(got).toMatchObject({ left: volume, op: 'greater', right: value(5e6) });
  });
});
