// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commands } from '../../core/commands';
import { contextMenus, isItem } from '../../core/contextmenu';
import { store } from '../../core/store';
import type { SymbolInfo } from '../../net/types';
import { registerWatchlist } from './commands';
import { facts } from './facts';
import { picked } from './picked';
import { viewSettings } from './settings';

const INDUSTRY: Record<string, string> = { 'US:MSFT': 'Software', 'US:ORCL': 'Software', 'US:KO': 'Beverages' };
const list = ['US:MSFT', 'US:KO', 'US:ORCL', 'BTCUSDT'];
let off: () => void;

beforeEach(() => {
  vi.spyOn(facts, 'get').mockImplementation((s) => ({ symbol: s, industry: INDUSTRY[s] }) as SymbolInfo);
  store.init({ version: 2, activeWatchlist: 'w', activeLayout: '', prefs: {}, watchlists: [{ id: 'w', name: 'w', sections: [{ name: 'Mine', symbols: list.map((symbol) => ({ symbol, display: symbol })) }] }] }, null);
  viewSettings.set({ group: 'industry' });
  off = registerWatchlist();
});
afterEach(() => {
  commands.run('watchlist.section.openAll');
  off();
  vi.restoreAllMocks();
});

const menu = (group: string): string[] =>
  contextMenus.build({ target: 'watchlist.group', data: { group }, x: 0, y: 0, origin: 'mouse' }).flatMap((it) => (isItem(it) ? [it.label] : []));
const stored = (): string => JSON.stringify(store.get().watchlists);

describe('the heading of a group that is no section of the list', () => {
  it('closes and opens its group, and all of them, without changing the list', () => {
    const before = stored();
    expect(menu('@Software').slice(0, 2)).toEqual(['Collapse section', 'Collapse all sections']);
    commands.run('watchlist.section.toggle', { section: -1, group: '@Software' });
    expect(menu('@Software').slice(0, 2)).toEqual(['Expand section', 'Collapse all sections']);
    expect(menu('@Beverages')[0]).toBe('Collapse section');
    commands.run('watchlist.section.closeAll');
    expect(commands.enabled('watchlist.section.closeAll')).toBe(false);
    expect(['@Software', '@Beverages', '@'].map((g) => menu(g)[0])).toEqual(['Expand section', 'Expand section', 'Expand section']);
    commands.run('watchlist.section.openAll');
    expect(commands.enabled('watchlist.section.openAll')).toBe(false);
    expect(stored()).toBe(before);
  });

  it('picks its symbols, opened, and offers nothing that only a section can do', () => {
    commands.run('watchlist.section.closeAll');
    commands.run('watchlist.section.select', { section: -1, group: '@Software' });
    expect(picked.list()).toEqual(['US:MSFT', 'US:ORCL']);
    expect(menu('@Software')[0]).toBe('Collapse section');
    expect(menu('@Software').join()).not.toMatch(/Rename|Delete|Move/);
  });

  it('leaves nothing to close where no headings are shown', () => {
    viewSettings.set({ group: 'none' });
    expect([commands.enabled('watchlist.section.closeAll'), commands.enabled('watchlist.section.openAll')]).toEqual([false, false]);
  });
});
