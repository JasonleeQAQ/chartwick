import { describe, expect, it } from 'vitest';
import type { AlertCondition, AlertOperand } from '../../net/types';
import { companyCondition } from './company';
import type { Draft } from './draft';
import { presetOf, readPreset, withPreset, type Preset } from './preset';

const value = (v: number): AlertOperand => ({ type: 'value', value: v });
const price: AlertOperand = { type: 'price' };
const rsi: AlertOperand = { type: 'plot', indicatorId: 'lib:rsi', plot: 0, plotTitle: 'RSI' };
const line: AlertOperand = { type: 'drawing', drawing: { id: 'd', shape: 'line', points: [{ t: 1, p: 1 }, { t: 2, p: 2 }] } };
const draft = (conditions: AlertCondition[], p: Partial<Draft> = {}): Draft => ({
  symbol: 'US:SPY',
  watchlist: '',
  tf: '5m',
  session: '',
  adj: '',
  conditions,
  trigger: 'once',
  cooldown: 60,
  expiresAt: 0,
  name: '',
  message: '',
  notify: { popup: true },
  ...p,
});
const ownScale = (id: string): boolean => id === 'lib:rsi';
const save = (d: Draft, expires?: number): Preset => presetOf(d, 'Mine', 1, expires, ownScale);

describe('a preset', () => {
  it('leaves out the price, the symbol and what belongs to one alert', () => {
    const p = save(draft([{ left: price, op: 'crossing_up', right: value(450) }], { trigger: 'every', cooldown: 300, message: 'up', notify: { popup: false, push: true, webhook: { url: 'https://example.com/x' } } }), 3600);
    expect(p).toEqual({ name: 'Mine', order: 1, conditions: [{ left: price, op: 'crossing_up' }], trigger: 'every', cooldown: 300, expires: 3600, message: 'up', notify: { popup: false, push: true, webhook: { url: 'https://example.com/x' } } });
    expect(save(draft([{ left: price, op: 'entering', right: line }])).conditions).toEqual([{ left: price, op: 'entering' }]);
    expect(save(draft([{ left: { type: 'time' }, op: 'reaches', right: { type: 'time', at: 9 } }]))).not.toHaveProperty('conditions');
  });

  it('keeps values that are no prices', () => {
    const above: AlertCondition = { left: rsi, op: 'greater', right: value(70) };
    expect(save(draft([above])).conditions).toEqual([above]);
    const average: AlertCondition = { left: { ...rsi, indicatorId: 'lib:sma' }, op: 'greater', right: value(450) };
    expect(save(draft([average])).conditions).toEqual([{ left: average.left, op: 'greater' }]);
    const move: AlertCondition = { left: price, op: 'moving_up_pct', right: value(3), bars: 5 };
    expect(save(draft([move])).conditions).toEqual([move]);
    expect(save(draft([{ ...move, op: 'moving_up' }])).conditions).toEqual([{ left: price, op: 'moving_up', bars: 5 }]);
  });

  it('is read from a document that may hold anything', () => {
    expect(readPreset(null)).toBeNull();
    expect(readPreset({ name: '' })).toBeNull();
    expect(readPreset({ name: 'x', trigger: 'never', cooldown: 'soon', conditions: [{ left: { type: 'plot' }, op: 'less' }], notify: { sound: 4, webhook: { url: 3 } } })).toEqual({
      name: 'x',
      order: 0,
      conditions: undefined,
      trigger: 'once',
      cooldown: 60,
      expires: undefined,
      message: '',
      notify: { popup: true, push: false },
    });
    const p = save(draft([{ left: rsi, op: 'less', right: value(30) }], { notify: { popup: true, push: true, loud: true, again: true, sound: { id: 'siren', seconds: 5 } } }), 0);
    expect(readPreset(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });

  it('gives a new alert its condition at the price asked for', () => {
    const d = draft([{ left: price, op: 'crossing', right: value(451) }]);
    const up = save(draft([{ left: price, op: 'greater', right: value(1) }], { message: 'up' }));
    expect(withPreset(d, up, 440, false)).toMatchObject({ symbol: 'US:SPY', message: 'up', conditions: [{ left: price, op: 'greater', right: value(451) }] });
    const band = save(draft([{ left: price, op: 'inside', right: value(1), right2: value(2) }]));
    expect(withPreset(d, band, 440, false).conditions[0]).toMatchObject({ op: 'inside', right: value(451), right2: value(455.51) });
    const osc = save(draft([{ left: rsi, op: 'greater', right: value(70) }]));
    expect(withPreset(d, osc, 440, true).conditions).toEqual([{ left: rsi, op: 'greater', right: value(70) }]);
  });

  it('leaves an alert on a company with that, as it is or by choice', () => {
    const above = save(draft([{ left: price, op: 'greater', right: value(450) }], { trigger: 'once_per_bar', message: 'Mine' }));
    for (const o of [{ type: 'figure', figure: 'pe' }, { type: 'report', figure: 'eps' }] as const) {
      const d = draft([companyCondition(o)]);
      expect(save(d).conditions).toBeUndefined();
      for (const asked of [false, true]) {
        const got = withPreset(d, above, 212, asked);
        expect(got.conditions).toEqual(d.conditions);
        // The one all begin with leaves its trigger alone; one that was chosen does not.
        expect([got.trigger, got.message]).toEqual([asked ? 'every' : d.trigger, 'Mine']);
      }
    }
  });

  it('leaves an alert on a drawing, a time or an indicator with that', () => {
    const up = save(draft([{ left: price, op: 'crossing_up', right: value(1) }]));
    const drawn = draft([{ left: price, op: 'crossing', right: line }]);
    expect(withPreset(drawn, up, 440, true).conditions).toEqual([{ left: price, op: 'crossing_up', right: line }]);
    // It must not lose its line to a move by so many per cent.
    const move = save(draft([{ left: price, op: 'moving_up_pct', right: value(3), bars: 5 }]));
    expect(withPreset(drawn, move, 440, true).conditions).toEqual(drawn.conditions);
    const timed = draft([{ left: { type: 'time' }, op: 'reaches', right: { type: 'time', at: 9 } }]);
    expect(withPreset(timed, up, 440, true).conditions).toEqual(timed.conditions);
    const own = draft([{ left: { ...rsi, indicatorId: 'lib:macd' }, op: 'crossing', right: value(0) }]);
    expect(withPreset(own, up, 440, false).conditions).toEqual([{ ...own.conditions[0], op: 'crossing_up' }]);
    const osc = save(draft([{ left: rsi, op: 'greater', right: value(70) }]));
    expect(withPreset(own, osc, 440, false).conditions).toEqual(own.conditions);
    expect(withPreset(own, osc, 440, true).conditions[0].left).toEqual(rsi);
    // Nor a list its move for a level that each of its symbols has elsewhere.
    const list = draft([{ left: price, op: 'moving_up_pct', right: value(3), bars: 1 }], { watchlist: 'w', symbol: '' });
    expect(withPreset(list, up, 0, false).conditions).toEqual(list.conditions);
  });

  it('leaves news and companies their condition, and their trigger unless it was chosen', () => {
    const up = save(draft([{ left: price, op: 'crossing_up', right: value(450) }], { message: 'up' }));
    for (const left of [{ type: 'figure', figure: 'pe' }, { type: 'report', figure: 'eps' }, { type: 'event', event: { kind: 'news' } }] as AlertOperand[]) {
      const d = draft([{ left, op: left.type === 'event' ? 'happens' : 'greater' }], { trigger: 'every' });
      expect(withPreset(d, up, 440, false)).toMatchObject({ conditions: d.conditions, trigger: 'every', message: 'up' });
      expect(withPreset(d, up, 440, true)).toMatchObject({ conditions: d.conditions, trigger: 'once' });
      expect(withPreset(d, { ...up, trigger: 'once_per_minute' }, 440, true).trigger).toBe('every');
      expect(save(d)).not.toHaveProperty('conditions');
    }
  });
});
