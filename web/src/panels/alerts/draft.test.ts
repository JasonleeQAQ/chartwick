import { describe, expect, it } from 'vitest';
import type { AlertCondition, AlertItem, AlertOperand } from '../../net/types';
import { changeOp, complete, draftOf, inputOf, insertAt, isAlone, isOf, isPlain, nextHour, opsFor, problemOf, settle, showsTf, sourceKey, type Draft, type ScriptFacts } from './draft';

const value = (v: number): AlertOperand => ({ type: 'value', value: v });
const price: AlertOperand = { type: 'price' };
const script: AlertOperand = { type: 'plot', indicatorId: 'lib:rsi' };
const channel: AlertOperand = { type: 'drawing', drawing: { id: 'd', shape: 'channel', points: [] } };
const draft = (p: Partial<Draft> = {}): Draft => ({
  symbol: 'US:SPY',
  watchlist: '',
  tf: '5m',
  session: '',
  adj: '',
  conditions: [{ left: price, op: 'crossing', right: value(100) }],
  trigger: 'once',
  cooldown: 60,
  expiresAt: 0,
  name: ' n ',
  message: '',
  notify: { popup: true },
  ...p,
});
const facts = (p: Partial<ScriptFacts> = {}): ScriptFacts => ({
  title: 'RSI',
  plots: [{ index: 0, title: 'RSI' }, { index: 1, title: 'MA' }],
  conditions: [],
  alertCalls: false,
  strategy: false,
  inputs: [],
  last: { 0: 55.123456789 },
  ...p,
});

describe('conditions of an alert', () => {
  it('gives a channel its second side and takes it away again', () => {
    const c = changeOp({ left: price, op: 'crossing', right: value(100) }, 'inside', 100);
    expect(c.right2).toEqual(value(101));
    expect(changeOp(c, 'less', 100)).toEqual({ left: price, op: 'less', right: value(100) });
  });

  it('replaces a price by an amount for "moving", and back', () => {
    const c = changeOp({ left: price, op: 'crossing', right: value(5000) }, 'moving_up_pct', 5000);
    expect(c).toMatchObject({ right: value(1), bars: 10 });
    const back = changeOp(c, 'crossing', 5000);
    expect(back.right).toEqual(value(5000));
    expect(back).not.toHaveProperty('bars');
  });

  it('knows which operators a drawing with two edges takes', () => {
    expect(opsFor({ left: price, op: 'crossing', right: channel })).toEqual(['entering', 'exiting', 'inside', 'outside']);
    expect(settle({ left: price, op: 'crossing', right: channel }, 1)).toMatchObject({ op: 'entering', right: channel });
    expect(settle({ left: price, op: 'crossing', right: channel }, 1).right2).toBeUndefined();
  });

  it('lets a script speak for itself', () => {
    const left: AlertOperand = { type: 'condition', indicatorId: 'user:x', plot: 0 };
    expect(settle({ left, op: 'crossing', right: value(1) }, 1)).toEqual({ left, op: 'fires' });
  });

  it('takes the first plot and its last value once the script is known', () => {
    const c: AlertCondition = { left: script, op: 'crossing' };
    expect(complete(c, () => null, 9)).toBe(c);
    const done = complete(c, () => facts(), 9);
    expect(done).toMatchObject({ left: { plot: 0, plotTitle: 'RSI' }, right: value(55.1235) });
    expect(complete(done, () => facts(), 9)).toBe(done);
  });

  it('compares a plot with another one of the same indicator', () => {
    const c: AlertCondition = { left: { ...script, plot: 0, plotTitle: 'RSI' }, op: 'crossing', right: script };
    expect(complete(c, () => facts(), 9).right).toMatchObject({ plot: 1 });
  });

  it('falls back to what a script without plots offers', () => {
    const c: AlertCondition = { left: script, op: 'crossing' };
    expect(complete(c, () => facts({ plots: [], conditions: [{ index: 2, title: 'Buy' }] }), 9)).toMatchObject({ left: { type: 'condition', plot: 2 }, op: 'fires' });
    expect(complete(c, () => facts({ strategy: true }), 9)).toMatchObject({ left: { type: 'order' }, op: 'fires' });
  });

  it('tells the same indicator with other inputs apart', () => {
    expect(sourceKey({ ...script, inputs: { b: 1, a: 2 } })).toBe(sourceKey({ ...script, inputs: { a: 2, b: 1 } }));
    expect(sourceKey({ ...script, inputs: { a: 2 } })).not.toBe(sourceKey(script));
    const rich = { ...script, strategy: { initialCapital: 5000 } };
    expect(sourceKey(rich)).not.toBe(sourceKey(script));
    expect(sourceKey(rich)).not.toBe(sourceKey({ ...script, inputs: rich.strategy }));
    expect(isOf(rich, { id: script.indicatorId ?? '' })).toBe(false);
    expect(isOf(rich, { id: script.indicatorId ?? '', strategy: rich.strategy })).toBe(true);
    // The same script on another indicator or a longer interval has other values than the server's.
    expect(isOf(rich, { id: script.indicatorId ?? '', strategy: rich.strategy, sources: { in_0: {} } })).toBe(false);
    expect([isPlain({}), isPlain({ sources: {} }), isPlain({ calcTf: '1D' })]).toEqual([true, true, false]);
  });

  it('keeps the properties of a strategy on the way to its orders', () => {
    const c: AlertCondition = { left: { ...script, strategy: { commissionValue: 1 } }, op: 'crossing' };
    expect(complete(c, () => facts({ strategy: true }), 9).left).toEqual({ type: 'order', indicatorId: script.indicatorId, strategy: { commissionValue: 1 } });
  });
});

describe('a time and a position', () => {
  const time: AlertOperand = { type: 'time' };
  const timed: AlertCondition = { left: time, op: 'reaches', right: { type: 'time', at: 5000 } };
  const upright: AlertOperand = { type: 'drawing', drawing: { id: 'v', shape: 'time', points: [{ t: 5000, p: 1 }] } };
  const plan: AlertOperand = { type: 'drawing', drawing: { id: 'p', shape: 'plan', points: [1, 2, 0.5].map((p) => ({ t: 1, p })) } };

  it('gives the clock a time to reach, and a price a value again', () => {
    const c = settle({ left: time, op: 'crossing', right: value(3) }, 3);
    expect(c).toMatchObject({ left: time, op: 'reaches', right: { type: 'time' } });
    expect((c.right?.at ?? 0) % 3600).toBe(0);
    expect(settle({ left: time, op: 'crossing', right: upright }, 3).right).toBe(upright);
    expect(settle({ ...timed, left: price }, 3)).toEqual({ left: price, op: 'crossing', right: value(3) });
    expect(settle({ left: price, op: 'crossing', right: upright }, 3).right).toEqual(value(3));
    expect([nextHour(3600 * 5), nextHour(3600 * 5 - 200)]).toEqual([3600 * 6, 3600 * 6]);
    expect(complete(timed, () => null, 3)).toBe(timed);
  });

  it('watches a position with the price alone', () => {
    expect(settle({ left: price, op: 'greater', right: plan, right2: value(1) }, 3)).toEqual({ left: price, op: 'crossing', right: plan });
    expect(settle({ left: { type: 'price', field: 'high' }, op: 'crossing', right: plan }, 3).right).toEqual(value(3));
    expect(opsFor({ left: price, op: 'crossing', right: plan })).toEqual(['crossing']);
    expect([isAlone({ left: price, op: 'crossing', right: plan }), isAlone(timed), isAlone({ left: price, op: 'crossing', right: value(1) })]).toEqual([true, true, false]);
  });

  it('is saved without what a time does not have', () => {
    const d = draft({ conditions: [timed], trigger: 'every', session: 'eth', expiresAt: 4000 });
    expect(inputOf(d)).toMatchObject({ trigger: 'once', cooldownSec: 0, tf: '', session: '', expiresAt: 0 });
    expect(problemOf(d, 4500)).toBeNull();
    expect(problemOf(d, 5000)).toBe('alert.err.past');
    expect(problemOf(d, 5000, true)).toBeNull();
    expect(problemOf(draft({ conditions: [{ ...timed, right: { type: 'time', at: 0 } }] }), 10)).toBe('alert.err.time');
  });
});

describe('what is saved', () => {
  it('names what is missing', () => {
    expect(problemOf(draft(), 10)).toBeNull();
    expect(problemOf(draft({ symbol: ' ' }), 10)).toBe('alert.err.symbol');
    expect(problemOf(draft({ conditions: [{ left: price, op: 'crossing', right: value(NaN) }] }), 10)).toBe('alert.err.value');
    expect(problemOf(draft({ conditions: [{ left: script, op: 'crossing', right: value(1) }] }), 10)).toBe('alert.err.plot');
    expect(problemOf(draft({ expiresAt: 9 }), 10)).toBe('alert.err.expires');
    expect(problemOf(draft({ notify: { popup: true, webhook: { url: 'example.com' } } }), 10)).toBe('alert.err.webhook');
  });

  it('sends the interval only when it means something', () => {
    expect(showsTf(draft())).toBe(false);
    expect(inputOf(draft())).toMatchObject({ tf: '', name: 'n', cooldownSec: 0, enabled: true });
    expect(inputOf(draft({ trigger: 'once_per_bar' })).tf).toBe('5m');
    expect(inputOf(draft({ trigger: 'every' })).cooldownSec).toBe(60);
  });

  it('starts a fired alert afresh and leaves a paused one alone', () => {
    const a = { ...inputOf(draft()), id: 'x', type: 'price', status: 'triggered', enabled: false, createdAt: 1, updatedAt: 1 } as AlertItem;
    expect(inputOf(draftOf(a), a).enabled).toBe(true);
    expect(inputOf(draftOf(a), { ...a, status: 'paused' }).enabled).toBe(false);
  });

  it('puts a placeholder at the caret', () => {
    expect(insertAt('at now', 2, 2, '{{close}}')).toEqual({ text: 'at {{close}} now', caret: 12 });
    expect(insertAt('', 0, 0, '{{close}}')).toEqual({ text: '{{close}}', caret: 9 });
  });
});

describe('an alert on an event', () => {
  const story: AlertCondition = { left: { type: 'event', event: { kind: 'story' } }, op: 'happens' };
  it('stands alone, without bars, session or price', () => {
    expect([isAlone(story), opsFor(story), sourceKey(story.left)]).toEqual([true, ['happens'], 'event:story']);
    const d = draft({ conditions: [story], trigger: 'once_per_bar', session: 'eth' });
    expect(showsTf(d)).toBe(false);
    expect(inputOf(d)).toMatchObject({ symbol: 'US:SPY', session: '', trigger: 'every', cooldownSec: 0 });
    expect(settle({ left: story.left, op: 'crossing', right: value(3) }, 100)).toEqual(story);
  });
  it('is of a flow in place of a symbol', () => {
    const d = draft({ symbol: '', conditions: [{ left: { type: 'event', event: { kind: 'story', flow: 'f' } }, op: 'happens' }] });
    expect(problemOf(d, 0)).toBeNull();
    expect(problemOf(draft({ symbol: '', conditions: [story] }), 0)).toBe('alert.err.symbol');
    expect(inputOf(d)).toMatchObject({ symbol: '', watchlist: '' });
  });
  it('needs the days before a report', () => {
    expect(problemOf(draft({ conditions: [{ left: { type: 'event', event: { kind: 'earnings' } }, op: 'happens' }] }), 0)).toBe('alert.err.value');
  });
});
