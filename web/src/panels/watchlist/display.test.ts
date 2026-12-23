// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { store } from '../../core/store';
import { isArranged, marketState, ordering } from './display';
import { viewSettings } from './settings';

beforeEach(() => {
  ordering.reset();
  store.init({ version: 2, activeWatchlist: 'w1', activeLayout: '', prefs: {}, watchlists: ['w1', 'w2'].map((id) => ({ id, name: id, sections: [] })) }, null);
});

describe('order by a column', () => {
  it('goes one way, the other and back, and belongs to one list', () => {
    const now = (): string => (ordering.get() ? `${ordering.get()?.key} ${ordering.get()?.desc ? 'down' : 'up'}` : 'own');
    const seen = ['chg', 'chg', 'chg', 'symbol', 'symbol', 'last'].map((k) => {
      ordering.next(k as 'chg');
      return now();
    });
    expect(seen).toEqual(['chg down', 'chg up', 'own', 'symbol up', 'symbol down', 'last down']);
    expect(isArranged()).toBe(true);
    store.update((s) => void (s.activeWatchlist = 'w2'));
    expect(now()).toBe('own');
    expect(isArranged()).toBe(false);
  });
});

describe('what a row shows', () => {
  it('is set for lines and cards apart and never without a name', () => {
    viewSettings.toggle('code');
    expect(viewSettings.parts()).toEqual(['logo', 'name', 'status']);
    viewSettings.toggle('name');
    expect(viewSettings.parts()).toEqual(['logo', 'code', 'status']);
    viewSettings.set({ table: false });
    expect(viewSettings.parts()).toEqual(['logo', 'code', 'name', 'status']);
  });

  it('tells the phase of the market only when the hours are known', () => {
    const hours = { regular: [['00:00', '24:00']] as Array<[string, string]>, extended: [], weekend: true, allDay: true };
    expect(marketState({ symbol: 'X', kind: 'crypto', timezone: 'UTC', hours, delay: 'realtime' })).toEqual({ phase: 'regular', delay: 0 });
    expect(marketState({ symbol: 'Y', timezone: 'UTC', hours: { ...hours, regular: [], allDay: false }, delay: 15 })).toEqual({ phase: '', delay: 15 });
    expect(marketState(undefined)).toBeNull();
  });
});
