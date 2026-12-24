// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { charts, type ChartHost } from '../../chart/host';
import { mergeState } from '../../core/merge';
import { store } from '../../core/store';
import { UndoStack } from '../../core/undo';
import { takeUnsaved } from '../../core/unsaved-left';
import { adoptCollapsed, edits } from './edits';
import { favorites, recent } from './lists';
import { LIMITS } from './moves';
import { watchlists } from './service';

const undo = new UndoStack();
const names = (): string[] => watchlists.all().map((w) => w.name);
const text = (): string => (watchlists.active()?.sections ?? []).map((s) => `${s.name}${s.collapsed ? '!' : ''}:${s.symbols.map((x) => x.symbol.slice(3)).join('')}`).join(' ');

store.useMerge(mergeState, takeUnsaved);

beforeEach(() => {
  undo.clear();
  charts.use({ undo } as unknown as ChartHost);
  const symbols = (l: string) => Array.from(l, (c) => ({ symbol: `US:${c}`, display: c }));
  store.init(
    {
      version: 2,
      activeWatchlist: 'w1',
      activeLayout: '',
      prefs: {},
      watchlists: [
        { id: 'w1', name: 'One', sections: [{ name: 'A', symbols: symbols('ABC') }, { name: 'B', symbols: symbols('DE') }] },
        { id: 'w2', name: 'Two', sections: [{ name: '', symbols: symbols('A') }] },
      ],
    },
    null,
  );
});

describe('watchlist edits', () => {
  it('are undone and redone one by one', () => {
    edits.move(['US:A'], { section: 1, before: null });
    edits.drop(['US:B', 'US:D']);
    edits.dropSection(1);
    expect(text()).toBe('A:CEA');
    undo.undo();
    expect(text()).toBe('A:C B:EA');
    undo.undo();
    expect(text()).toBe('A:BC B:DEA');
    undo.undo();
    expect(text()).toBe('A:ABC B:DE');
    undo.redo();
    expect(text()).toBe('A:BC B:DEA');
  });

  it('are undone without what another device has changed since', () => {
    edits.drop(['US:A']);
    store.receive(structuredClone(store.get()));
    const remote = structuredClone(store.get());
    remote.watchlists[0].sections[0].symbols.push({ symbol: 'US:Z', display: 'Z' });
    store.receive(remote);
    undo.undo();
    expect(text()).toBe('A:ABCZ B:DE');
    undo.redo();
    expect(text()).toBe('A:BCZ B:DE');
  });

  it('are undone although a section was closed meanwhile or the other list changed', () => {
    edits.drop(['US:A']);
    edits.collapse(true, [1]);
    const remote = structuredClone(store.get());
    remote.watchlists[1].name = 'Renamed elsewhere';
    store.receive(remote);
    undo.undo();
    expect(text()).toContain('A:ABC');
    expect(names()).toEqual(['One', 'Renamed elsewhere']);
  });

  it('bring a deleted list back to its place and open it', () => {
    edits.remove('w1');
    expect([names(), store.get().activeWatchlist]).toEqual([['Two'], 'w2']);
    edits.remove('w2');
    expect(names()).toEqual(['Two']);
    undo.undo();
    expect([names(), store.get().activeWatchlist]).toEqual([['One', 'Two'], 'w1']);
    const id = edits.make('Three', [{ name: 'X', symbols: [] }]);
    expect(store.get().activeWatchlist).toBe(id);
    undo.undo();
    expect([names(), store.get().activeWatchlist]).toEqual([['One', 'Two'], 'w1']);
  });

  it('add each symbol once, below a row or on top', () => {
    expect(edits.add(['US:X', 'US:A', 'US:X'])).toBe(1);
    expect(edits.add(['US:Y'], { after: 'US:D' })).toBe(1);
    expect(edits.add(['US:A'])).toBe(0);
    expect(text()).toBe('A:XABC B:DYE');
  });

  it('stop at the limits of the server', () => {
    const many = Array.from({ length: LIMITS.symbols - 5 }, (_, i) => `US:N${i}`);
    expect(edits.add(many)).toBe(LIMITS.symbols - 5);
    expect(edits.add(['US:ONE'])).toBe(-1);
    expect(watchlists.symbols()).toHaveLength(LIMITS.symbols);
    for (let i = 0; i < 60; i++) edits.make(`L${i}`);
    expect(watchlists.all()).toHaveLength(LIMITS.lists);
  });

  it('move rows a step, one or several', () => {
    edits.shift(['US:B'], 'up');
    expect(text()).toBe('A:BAC B:DE');
    edits.shift(['US:B', 'US:A'], 'down');
    expect(text()).toBe('A:CBA B:DE');
    edits.shift(['US:A', 'US:E'], 'top');
    expect(text()).toBe('A:ACB B:ED');
    edits.shift(['US:A'], 'bottom');
    expect(text()).toBe('A:CBA B:ED');
    edits.shift(['US:B'], 'down');
    expect(text()).toBe('A:CAB B:ED');
  });

  it('start a section at a row and in an empty list', () => {
    edits.split('US:B', 'New');
    expect(text()).toBe('A:A New:BC B:DE');
    edits.make('Empty');
    edits.addSection('First');
    expect(text()).toBe('First:');
  });

  it('sort with rows without a price last', () => {
    const q: Record<string, { last: number; chg: number }> = { 'US:A': { last: 1, chg: 0.01 }, 'US:C': { last: 2, chg: 0.03 } };
    edits.sort('chg', true, (s) => q[s], 0);
    expect(text()).toBe('A:CAB B:DE');
    edits.sort('chg', false, (s) => q[s], 0);
    expect(text()).toBe('A:ACB B:DE');
  });
});

describe('a file', () => {
  it('fills up sections of the same name and brings the others', () => {
    expect(edits.join([{ name: 'B', symbols: [{ symbol: 'US:X' }, { symbol: 'US:A' }] }, { name: 'New', symbols: [{ symbol: 'US:Y' }] }])).toBe(2);
    expect(text()).toBe('A:ABC B:DEX New:Y');
    undo.undo();
    expect(text()).toBe('A:ABC B:DE');
  });
});

describe('flags', () => {
  const flags = (): unknown => store.get().prefs['watch.flags'] ?? {};

  it('give a symbol one colour, whose list can be opened and changed', () => {
    edits.flag(['US:A', 'US:D'], 'red');
    edits.flag(['US:D', 'US:E'], 'blue');
    expect(flags()).toEqual({ red: ['US:A'], blue: ['US:D', 'US:E'] });
    expect(watchlists.flagged().map((w) => w.id)).toEqual(['flag:red', 'flag:blue']);
    edits.open('flag:blue');
    expect(watchlists.active()).toBe(watchlists.active());
    expect(watchlists.symbols()).toEqual(['US:D', 'US:E']);
    edits.add(['US:A', 'US:X']);
    expect(flags()).toEqual({ blue: ['US:A', 'US:X', 'US:D', 'US:E'] });
    edits.move(['US:E'], { section: 0, before: 'US:A' });
    edits.drop(['US:X']);
    expect(flags()).toEqual({ blue: ['US:E', 'US:A', 'US:D'] });
    for (let i = 0; i < 3; i++) undo.undo();
    expect(flags()).toEqual({ red: ['US:A'], blue: ['US:D', 'US:E'] });
    // The lists themselves have not changed.
    expect(watchlists.all()[0].sections[0].symbols).toHaveLength(3);
    edits.open('w2');
    expect(watchlists.active()?.name).toBe('Two');
  });

  it('go all at once and come back', () => {
    edits.flag(['US:A'], 'pink');
    edits.unflagAll();
    expect(flags()).toEqual({});
    undo.undo();
    expect(flags()).toEqual({ pink: ['US:A'] });
  });
});

describe('lists', () => {
  it('remember when they were open and which are favourites', () => {
    edits.open('w2');
    expect(recent.list().map((w) => w.id)).toEqual(['w2', 'w1']);
    favorites.toggle('w1');
    expect(favorites.has('w1')).toBe(true);
    edits.remove('w1');
    expect([favorites.list(), recent.list().map((w) => w.id)]).toEqual([[], ['w2']]);
  });

  it('take over which sections were closed in this browser, once', () => {
    localStorage.setItem('chartwick.watch.collapsed', JSON.stringify(['w1:B', 'gone:X']));
    adoptCollapsed();
    expect(text()).toBe('A:ABC B!:DE');
    edits.collapse(false);
    adoptCollapsed();
    expect(text()).toBe('A:ABC B:DE');
  });
});
