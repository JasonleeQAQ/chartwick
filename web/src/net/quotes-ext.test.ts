import { afterEach, expect, it, vi } from 'vitest';
import { extOf, QuoteHub } from './quotes';
import type { QuoteItem } from './types';

afterEach(() => vi.useRealTimers());

it('gives a price outside the regular hours only while they run', () => {
  const until = Date.UTC(2026, 11, 17, 1) / 1000;
  const q: QuoteItem = { symbol: 'US:AAPL', last: 100, open: 99, chg: 0.01, ext: { session: 'post', price: 101, chg: 0.01, at: until - 60, until } };
  vi.useFakeTimers({ now: until * 1000 - 1 });
  expect(extOf(q)?.price).toBe(101);
  vi.setSystemTime(until * 1000);
  expect(extOf(q)).toBeUndefined();
  expect(extOf({ ...q, ext: undefined })).toBeUndefined();
  expect(extOf(undefined)).toBeUndefined();
});

it('has a price to trade at only while somebody follows the symbol', () => {
  const hub = new QuoteHub(() => undefined);
  const q: QuoteItem = { symbol: 'BTCUSDT', last: 100, open: 99, chg: 0.01 };
  const stop = hub.subscribe(['BTCUSDT'], () => undefined);
  hub.receive([q]);
  expect(hub.live('BTCUSDT')).toBe(q);
  stop();
  expect(hub.live('BTCUSDT')).toBeUndefined();
  expect(hub.get('BTCUSDT')).toBe(q);
});

it('tells who only listens, and asks for nothing on their behalf', () => {
  const asked = vi.fn();
  const hub = new QuoteHub(asked);
  const heard = vi.fn();
  const stop = hub.hear(heard);
  const q: QuoteItem = { symbol: 'BTCUSDT', last: 100, open: 99, chg: 0.01 };
  hub.receive([q]);
  stop();
  hub.receive([q]);
  expect(heard.mock.calls).toEqual([[[q]]]);
  expect(hub.live('BTCUSDT')).toBeUndefined();
  expect(asked).not.toHaveBeenCalled();
});

it('asks for nothing while nobody sees the page, and takes no price from before to trade at', async () => {
  const asked: string[][] = [];
  const hub = new QuoteHub((l) => void asked.push(l));
  const q: QuoteItem = { symbol: 'BTCUSDT', last: 100, open: 99, chg: 0.01 };
  hub.subscribe(['BTCUSDT'], () => undefined);
  await Promise.resolve();
  hub.receive([q]);
  hub.rest(true);
  hub.subscribe(['US:AAPL'], () => undefined);
  await Promise.resolve();
  hub.rest(false);
  await Promise.resolve();
  expect(asked).toEqual([['BTCUSDT'], [], ['BTCUSDT', 'US:AAPL']]);
  expect(hub.get('BTCUSDT')).toBe(q);
  expect(hub.live('BTCUSDT')).toBeUndefined();
  hub.receive([q]);
  expect(hub.live('BTCUSDT')).toBe(q);
});
