import { beforeEach, describe, expect, it } from 'vitest';
import { store } from '../../core/store';
import { History } from './history';
import { market } from './market';
import { presetScreen, withCondition } from './model';
import { screen } from './state';

describe('History', () => {
  it('goes back and forward, and a new step ends the way forward', () => {
    const x = new History<number>();
    expect([x.canUndo, x.canRedo, x.undo(0), x.redo(0)]).toEqual([false, false, undefined, undefined]);
    x.push(1);
    x.push(2); // 3 is there now
    expect([x.undo(3), x.undo(2), x.canUndo]).toEqual([2, 1, false]);
    expect([x.redo(1), x.canRedo]).toEqual([2, true]);
    x.push(2);
    expect([x.canRedo, x.undo(9), x.undo(2)]).toEqual([false, 2, 1]);
  });

  it('keeps one step for what goes on, and a bounded number of them', () => {
    const x = new History<number>(3);
    x.push(1, 'q');
    x.push(2, 'q');
    x.push(3);
    x.push(4, 'q');
    expect([x.undo(5), x.undo(4), x.undo(3), x.canUndo]).toEqual([4, 3, 1, false]);
    [1, 2, 3, 4, 5].forEach((n) => x.push(n));
    expect([x.undo(6), x.undo(5), x.undo(4), x.canUndo]).toEqual([5, 4, 3, false]);
  });
});

describe('the screen', () => {
  beforeEach(() => {
    store.init({ version: 2, activeWatchlist: '', activeLayout: '', prefs: {}, watchlists: [] }, null);
    market.set('stocks');
    while (screen.canUndo) screen.undo();
  });

  it('comes back with its name', () => {
    const gainers = presetScreen('gainers');
    screen.open(gainers, 'preset:gainers');
    screen.set(withCondition(screen.get(), { col: 'price', from: 10 }));
    screen.set({ q: 'a' });
    screen.set({ q: 'ap' });
    screen.open(presetScreen('largest'), 's-1');
    expect(screen.id).toBe('s-1');
    screen.undo();
    expect([screen.id, screen.get().q, screen.get().where.length]).toEqual(['preset:gainers', 'ap', 2]);
    screen.undo();
    expect([screen.get().q, screen.get().where.length]).toEqual(['', 2]);
    screen.undo();
    expect(screen.get()).toEqual(gainers);
    screen.undo();
    expect([screen.id, screen.canUndo]).toEqual(['', false]);
    screen.redo();
    expect([screen.id, screen.get().sort]).toEqual(['preset:gainers', 'pct']);
  });

  it('is not a step when nothing changes, and each market has its own', () => {
    screen.set({ sort: screen.get().sort });
    expect(screen.canUndo).toBe(false);
    screen.set({ up: true });
    market.set('coins');
    expect([screen.canUndo, screen.get().up]).toEqual([false, false]);
    market.set('stocks');
    expect(screen.canUndo).toBe(true);
  });
});
