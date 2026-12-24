import { expect, it } from 'vitest';
import type { BarsResponse } from '../../net/types';
import type { FetchBars } from '../replay/feed';
import { Unseen } from './unseen';

const T0 = 1_700_006_400;
/** Minutes without an end; an hour is made of them. A page holds as many as asked for. */
const market = (asked: string[] = []): FetchBars => async (symbol, tf, q) => {
  asked.push(`${symbol} ${tf}`);
  const size = tf === '1h' ? 3600 : 60;
  const n = q.limit ?? 500;
  const first = q.from !== undefined ? Math.ceil(q.from / size) * size : Math.ceil(q.before! / size) * size - n * size;
  const t = Array.from({ length: n }, (_, i) => first + i * size);
  return { symbol, tf, t, o: t, h: t, l: t, c: t, v: t, more: true, newer: true } as BarsResponse;
};
const minutes = { tf: '1m', grain: '1m', session: undefined, adj: undefined };

it('reads the bars of a symbol along that is on no chart, each once and none left out', async () => {
  const u = new Unseen(market(), () => 2e9);
  const a = u.steps('B', minutes, T0, T0 + 60);
  // Asked for again before the first answer; then a weekend, which is more than was fetched ahead
  const b = u.steps('B', minutes, T0 + 60, T0 + 180);
  const c = u.steps('B', minutes, T0 + 180, T0 + 180 + 2 * 86_400);
  const got = [await a, await b, await c].map((x) => x.bars.map((k) => k.time));
  expect(got.map((l) => l.length)).toEqual([1, 2, 2880]);
  expect(got.flat()).toEqual(Array.from({ length: 2883 }, (_, i) => T0 + i * 60));
});

it('gives a bar that was not over when it is, from where the last one ended', async () => {
  const u = new Unseen(market(), () => 2e9);
  const hours = { ...minutes, tf: '1h', grain: '1h' };
  expect((await u.steps('B', hours, T0 + 3600, T0 + 5400)).bars).toEqual([]);
  expect(await u.steps('B', hours, T0 + 5400, T0 + 7200)).toMatchObject({ since: T0 + 3600, bars: [{ time: T0 + 3600 }] });
  // The interval of the leading chart changed; the place did not.
  expect(await u.steps('B', minutes, T0 + 7200, T0 + 7260)).toMatchObject({ since: T0 + 7200, bars: [{ time: T0 + 7200 }] });
});
