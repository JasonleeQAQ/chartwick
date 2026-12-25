import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IndicatorInfo } from '../net/types';

const kept = vi.hoisted(() => ({ now: {} as Record<string, unknown> }));
vi.mock('../core/store', () => ({
  prefs: { get: (k: string, d: unknown) => kept.now[k] ?? d, set: (k: string, v: unknown) => void (kept.now[k] = v), on: () => () => undefined },
  store: { get: () => ({}) },
}));

import { defaultProps, keepDefaultProps } from '../features/strategy/defaults';
import { staleAlerts } from '../features/strategy/stale-alerts';
import { isOf, sourceKey } from '../panels/alerts/draft';
import type { AlertItem } from '../net/types';
import { groupIndicators } from './catalog-groups';
import { favorites, recent } from './chosen';
import { defaultsOf, hasDefaults } from './defaults';
import { dropDefaults, saveDefaults } from './defaults-edit';
import { currentId, keyOf, sameId, setOtherNames } from './other-names';

const info = (id: string): IndicatorInfo => ({ id, name: id, short: id, category: 'Trend', kind: 'builtin', pane: 'overlay', inputs: [] }) as unknown as IndicatorInfo;

describe('other names an indicator may have in saved data', () => {
  beforeEach(() => {
    kept.now = {};
    setOtherNames({ 'mine:trend': 'extra:trend', 'mine:swing': 'extra:swing', 'mine:breakout': 'lib:box_breakout' });
  });

  it('are understood, and nothing else is changed', () => {
    for (const id of ['lib:levels', 'user:mine-1a2b', 'extra:trend', 'native:tpo', 'nobody:knows', '', 'constructor']) expect(currentId(id)).toBe(id);
    expect(currentId('mine:trend')).toBe('extra:trend');
    expect(sameId('mine:trend', 'extra:trend') && sameId(undefined, undefined)).toBe(true);
    expect(sameId('mine:trend', 'mine:swing') || sameId('lib:levels', undefined)).toBe(false);
  });

  it('are none when the server says none, or nonsense: every id is only itself then', () => {
    for (const raw of [undefined, null, 'x', [], {}, { 'mine:trend': 5, 'mine:swing': '' }]) {
      setOtherNames(raw);
      expect(currentId('mine:trend')).toBe('mine:trend');
      expect(currentId('mine:swing')).toBe('mine:swing');
      expect(favorites.has('extra:trend')).toBe(false);
    }
    kept.now = { indicatorFavorites: ['mine:trend'], indicatorDefaults: { 'mine:trend': { inputs: { a: 1 } } } };
    favorites.toggle('lib:levels');
    saveDefaults('extra:trend', { key: 'k', id: 'extra:trend', visible: true, inputs: { a: 2 } });
    expect(kept.now).toEqual({ indicatorFavorites: ['mine:trend', 'lib:levels'], indicatorDefaults: { 'mine:trend': { inputs: { a: 1 } }, 'extra:trend': { inputs: { a: 2 } } } });
  });

  it('a favourite and one used last are found under either name, and stay as they are stored', () => {
    kept.now = { indicatorFavorites: ['mine:trend', 'lib:levels'], indicatorRecent: ['mine:swing'] };
    expect(favorites.has('extra:trend') && favorites.has('mine:trend')).toBe(true);
    const groups = new Map(groupIndicators([info('extra:trend'), info('extra:swing')], ''));
    expect(groups.get('favorites')?.map((i) => i.id)).toEqual(['extra:trend']);
    expect(groups.get('recent')?.map((i) => i.id)).toEqual(['extra:swing']);
    expect(kept.now.indicatorFavorites).toEqual(['mine:trend', 'lib:levels']);
    favorites.toggle('extra:trend');
    expect(kept.now.indicatorFavorites).toEqual(['lib:levels']);
    recent.add('extra:swing');
    expect(recent.list()).toEqual(['extra:swing']);
  });

  it('defaults of the user go on under the name they were stored with', () => {
    kept.now = { indicatorDefaults: { 'mine:trend': { inputs: { a: 1 } } }, strategyDefaults: { 'mine:breakout': { capital: 5 } } };
    expect(hasDefaults('extra:trend')).toBe(true);
    expect(defaultsOf('extra:trend')).toEqual({ inputs: { a: 1 } });
    saveDefaults('extra:trend', { key: 'k', id: 'extra:trend', visible: true, inputs: { a: 2 } });
    expect(kept.now.indicatorDefaults).toEqual({ 'mine:trend': { inputs: { a: 2 } } });
    dropDefaults('extra:trend');
    expect(kept.now.indicatorDefaults).toEqual({});
    expect(defaultProps('lib:box_breakout')).toEqual({ capital: 5 });
    keepDefaultProps('lib:box_breakout', undefined);
    expect(kept.now.strategyDefaults).toEqual({});
    expect(keyOf({}, 'toString')).toBe('toString');
  });

  it('an alert is on the indicator of the chart, whichever name each has', () => {
    const o = { type: 'plot' as const, indicatorId: 'mine:trend', inputs: { a: 1 } };
    expect(isOf(o, { id: 'extra:trend', inputs: { a: 1 } })).toBe(true);
    expect(sourceKey(o)).toBe(sourceKey({ ...o, indicatorId: 'extra:trend' }));
    const alert = { symbol: 'US:SPY', status: 'active', conditions: [{ left: { ...o, indicatorId: 'mine:breakout' }, op: 'fires' }] } as unknown as AlertItem;
    const inst = { id: 'lib:box_breakout', inputs: { a: 1 }, strategy: { capital: 1 } } as unknown as Parameters<typeof staleAlerts>[1];
    expect(staleAlerts([alert], inst, 'US:SPY')).toHaveLength(1);
  });
});
