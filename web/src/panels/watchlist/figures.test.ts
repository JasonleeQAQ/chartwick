// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StockReply, StockRow } from '../../features/markets/types';
import './figure-words'; // loaded late: on a busy machine later than a test waits
import { fitting } from './display';
import { Figures } from './figures';
import { readView } from './settings';

const reply = (rows: Array<Partial<StockRow>>, more: Partial<StockReply> = {}): StockReply => ({ state: 'ok', rows: rows as StockRow[], total: rows.length, count: 9, asOf: 1, sources: [], ...more });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function make(answer: (url: URL) => StockReply | Error) {
  const urls: string[] = [];
  const f = new Figures((path) => {
    urls.push(path);
    const r = answer(new URL(path, 'http://x'));
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  });
  return { f, urls, wait: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
}

it('asks both tables for the list, and only the stocks when indicators are all it wants', async () => {
  const m = make((u) => (u.pathname.endsWith('stocks') ? reply([{ symbol: 'US:A', cap: 5, tech: { rsi: 61 } }], { technical: { stocks: 1, day: '2026-12-22' } }) : reply([{ symbol: 'US:SPY', cap: 7 }])));
  m.f.follow('w1', ['cap', 'rsi']);
  await vi.waitFor(() => expect(m.f.loaded).toBe(true));
  expect(m.urls).toEqual(['/api/markets/stocks?list=w1&limit=1000&cols=rsi', '/api/markets/funds?list=w1&limit=1000']);
  expect([m.f.value('US:A', 'cap'), m.f.value('US:A', 'rsi'), m.f.value('US:SPY', 'cap'), m.f.value('US:SPY', 'rsi'), m.f.value('BTCUSDT', 'cap'), m.f.asOf]).toEqual([5, 61, 7, undefined, undefined, '2026-12-22']);
  m.f.follow('w1', ['rsi']);
  await m.wait(1);
  expect(m.urls.slice(2)).toEqual(['/api/markets/stocks?list=w1&limit=1000&cols=rsi']);
  // Once a minute, until nothing is wanted any more.
  await m.wait(60_000);
  expect(m.urls.length).toBe(4);
  m.f.follow();
  await m.wait(200_000);
  expect(m.urls.length).toBe(4);
});

it('keeps what a table said that does not answer, but nothing of another list', async () => {
  let down = false;
  const m = make((u) => (down && u.pathname.endsWith('funds') ? new Error('away') : reply([{ symbol: u.pathname.endsWith('funds') ? 'US:SPY' : 'US:A', cap: 1 }])));
  m.f.follow('w1', ['cap']);
  await vi.waitFor(() => expect(m.f.loaded).toBe(true));
  down = true;
  await m.wait(60_001);
  expect(m.f.value('US:SPY', 'cap')).toBe(1);
  m.f.follow('w2', ['cap']);
  expect([m.f.loaded, m.f.value('US:A', 'cap')]).toEqual([false, undefined]);
  await m.wait(1);
  expect([m.f.value('US:A', 'cap'), m.f.value('US:SPY', 'cap')]).toEqual([1, undefined]);
});

it('takes no late answer for a list that is gone', async () => {
  const open: Array<(r: StockReply) => void> = [];
  const f = new Figures(() => new Promise((ok) => open.push(ok)));
  f.follow('w1', ['rsi']);
  await vi.advanceTimersByTimeAsync(1);
  f.follow('w2', ['rsi']);
  await vi.advanceTimersByTimeAsync(1);
  open[1](reply([{ symbol: 'US:B', tech: { rsi: 2 } }]));
  await vi.waitFor(() => expect(f.value('US:B', 'rsi')).toBe(2));
  open[0](reply([{ symbol: 'US:A', tech: { rsi: 1 } }]));
  await vi.advanceTimersByTimeAsync(1);
  expect(f.value('US:A', 'rsi')).toBeUndefined();
});

it('reads figures among the columns, and shows on a phone as many as fit', () => {
  const { cols } = readView({ cols: ['rsi', 'last', 'cap', 'candles', 'nonsense'] });
  expect(cols).toEqual(['last', 'cap', 'rsi']);
  expect(fitting(['last', 'chg', 'cap', 'pe', 'rsi', 'sma50'], 390)).toEqual(['last', 'chg', 'cap', 'pe', 'rsi']);
  expect(fitting(['last', 'chg'], 320)).toEqual(['last', 'chg']);
  // Before or after the hours: the volume makes room, and the change in points if it must.
  expect(fitting(['last', 'chg', 'vol', 'ext'], 390)).toEqual(['last', 'chg', 'vol', 'ext']);
  expect(fitting(['last', 'chg', 'vol', 'ext'], 366)).toEqual(['last', 'chg', 'ext']);
  expect(fitting(['last', 'abs', 'chg', 'vol', 'ext', 'cap'], 366)).toEqual(['last', 'chg', 'ext']);
});
