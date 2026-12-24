import { expect, it } from 'vitest';
import type { BarsResponse, WSBarMsg } from '../../net/types';
import type { MarketApi } from '../loader';
import { CompareFeed } from './feed';

const setup = () => {
  let there = true;
  let upTo = 180;
  const asked: number[] = [];
  const api = {
    subscribe: () => undefined,
    unsubscribe: () => undefined,
    info: async () => ({ symbol: 'US:B', timezone: 'UTC' }),
    bars: async (_s: string, _tf: string, q: { from: number }) => {
      asked.push(q.from);
      if (!there) throw new TypeError('Failed to fetch');
      const t = [60, 120, 180, 240, 300, 360].filter((x) => x >= q.from && x <= upTo);
      return { symbol: 'US:B', tf: '1m', t, o: t, h: t, l: t, c: t, v: t } as unknown as BarsResponse;
    },
  } as unknown as MarketApi;
  const feed = new CompareFeed(api, 'x', 'US:B', { tf: () => '1m', session: () => undefined, adj: () => undefined, zone: () => 'UTC', changed: () => undefined });
  const live = (t: number): void => {
    upTo = t;
    feed.onBar({ type: 'bar', symbol: 'US:B', tf: '1m', t, o: t, h: t, l: t, c: t, v: 1 } as unknown as WSBarMsg);
  };
  const times = (): number[] => Array.from({ length: feed.bars.length }, (_, i) => feed.bars.at(i)!.time);
  const settled = (): Promise<void> => new Promise((r) => setTimeout(r));
  return { feed, live, times, settled, asked, net: (on: boolean) => (there = on) };
};

it('comes back by itself when it failed for want of a connection', async () => {
  const { feed, times, settled, net } = setup();
  net(false);
  feed.cover(60);
  await settled();
  expect(feed.error).toBe('Failed to fetch');
  net(true);
  await feed.resume(60);
  expect([feed.error, times()]).toEqual(['', [60, 120, 180]]);
});

it('knows where a hole begins that could not be filled at once', async () => {
  const { feed, live, times, settled, asked, net } = setup();
  feed.cover(60);
  await settled();
  net(false);
  await feed.resume(60);
  live(360);
  expect(times()).toEqual([60, 120, 180, 360]);
  net(true);
  await feed.resume(60);
  expect(times()).toEqual([60, 120, 180, 240, 300, 360]);
  expect(asked).toHaveLength(3);
});
