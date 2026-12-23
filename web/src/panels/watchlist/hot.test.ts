// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { store } from '../../core/store';
import type { ListsReply, StockRow } from '../../features/markets/types';
import './commands';
import { edits } from './edits';
import { HOT, HOT_MARKETS, hotId, HotLists } from './hot';
import { hotLists, isHotList, watchlists } from './service';

const reply = (symbols: string[], more: Partial<ListsReply> = {}): ListsReply =>
  ({ state: 'ok', count: 9, total: 9, asOf: 1, sources: [], groups: [], tops: [{ id: 'gainers', rows: symbols.map((symbol) => ({ symbol, name: '' }) as StockRow) }], ...more }) as ListsReply;

beforeEach(() => {
  vi.useFakeTimers();
  store.init({ version: 2, activeWatchlist: 'w', activeLayout: '', prefs: {}, watchlists: [{ id: 'w', name: 'Mine', sections: [{ name: '', symbols: [{ symbol: 'US:A' }] }] }] }, null);
});
afterEach(() => {
  vi.useRealTimers();
  hotLists.of = () => undefined;
});

it('opens as any other list, follows the table and is given up when another is opened', async () => {
  let answer: ListsReply | Error = reply(['US:X', 'COIN:none', 'US:Y']);
  const asked: string[] = [];
  const lists = new HotLists(() => store.look(), (url) => (asked.push(url), answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)));
  hotLists.of = lists.of;
  const seen: number[] = [];
  const id = hotId('stocks', 'gainers');
  edits.open(id);
  store.subscribe((s) => watchlists.active(s), (w) => seen.push(w?.sections[0].symbols.length ?? -1));
  expect([watchlists.active()?.id, watchlists.symbols()]).toEqual([id, []]);
  lists.follow(id);
  await vi.advanceTimersByTimeAsync(1);
  expect([watchlists.symbols(), seen]).toEqual([['US:X', 'US:Y'], [2]]);
  // The same symbols again are no change, no answer loses nothing.
  answer = reply(['US:X', 'COIN:none', 'US:Y']);
  await vi.advanceTimersByTimeAsync(60_000);
  answer = new Error('away');
  await vi.advanceTimersByTimeAsync(60_000);
  expect([asked.length, seen.length, watchlists.symbols().length]).toEqual([3, 1, 2]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(asked.length).toBe(4);
  edits.open('w');
  lists.follow('');
  await vi.advanceTimersByTimeAsync(200_000);
  expect([asked.length, watchlists.active()?.id]).toEqual([4, 'w']);
});

it('cannot be changed', () => {
  const lists = new HotLists(() => undefined);
  hotLists.of = lists.of;
  edits.open(hotId('coins', 'newest'));
  const before = JSON.stringify(store.get());
  edits.add(['US:B']);
  edits.drop(['US:A']);
  edits.clear();
  edits.addSection('No');
  edits.sort('symbol', true, () => undefined);
  edits.collapse(true);
  expect(JSON.stringify(store.get())).toBe(before);
  // A copy is one's own.
  const id = edits.make('Copy', watchlists.active()?.sections);
  expect(watchlists.active()?.id).toBe(id);
});

it('all have names, and what is no list any more opens the last own one', () => {
  hotLists.of = new HotLists(() => undefined).of;
  for (const m of HOT_MARKETS) for (const top of HOT[m]) expect(hotLists.of(hotId(m, top))?.name).not.toMatch(/watch\.|^$/);
  store.update((s) => void (s.prefs['watch.flagList'] = 'hot:stocks:nosuch'));
  expect([isHotList('hot:stocks:nosuch'), watchlists.active()?.id]).toEqual([true, 'w']);
});
