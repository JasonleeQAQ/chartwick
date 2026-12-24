import { describe, expect, it } from 'vitest';
import type { BarsResponse } from '../../net/types';
import { ReplayFeeder, skipped } from './feeder';
import type { Feed } from './types';

const bar = (t: number, p = 10): Feed['bars'][number] => ({ t, o: p, h: p, l: p, c: p });

describe('bars on their way to the account of a replay', () => {
  it('those of a jump come before the ones after it, however long they take', async () => {
    const got: number[] = [];
    const f = new ReplayFeeder(async (x) => void got.push(...x.bars.map((b) => b.t)), () => expect.unreachable());
    let come: (l: Feed[]) => void = () => undefined;
    f.add({ symbol: 'A', size: 60, bars: [bar(1)] });
    f.later(new Promise((r) => (come = r)));
    f.add({ symbol: 'A', size: 60, bars: [bar(5)] });
    f.add({ symbol: 'A', size: 60, bars: [bar(6)] });
    await Promise.resolve();
    come([{ symbol: 'A', size: 60, bars: [bar(2), bar(3), bar(4)] }]);
    await f.flush();
    await f.flush();
    expect(got).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('of two symbols, step by step, are one request each; what came before a failure is sent', async () => {
    const got: string[] = [];
    const lost: unknown[] = [];
    const f = new ReplayFeeder(async (x) => void got.push(`${x.symbol}${x.bars.map((b) => b.t).join()}`), (e) => lost.push(e));
    let come: (l: Feed[]) => void = () => undefined;
    f.later(new Promise((r) => (come = r)));
    for (let i = 1; i <= 3; i++) {
      f.add({ symbol: 'A', size: 60, bars: [bar(i)] });
      f.later(Promise.resolve([{ symbol: 'B', size: 60, bars: [bar(i)] }]));
    }
    f.later(Promise.reject(new Error('gone')));
    come([]);
    await f.flush();
    await f.flush();
    expect(got).toEqual(['A1,2,3', 'B1,2,3']);
    expect(lost).toHaveLength(1);
  });

  it('nothing of before reaches an account that started over', async () => {
    const got: number[] = [];
    const f = new ReplayFeeder(async (x) => void got.push(...x.bars.map((b) => b.t)), () => expect.unreachable());
    let come: (l: Feed[]) => void = () => undefined;
    f.later(new Promise((r) => (come = r)));
    f.clear();
    come([{ symbol: 'A', size: 60, bars: [bar(2)] }]);
    f.add({ symbol: 'A', size: 60, bars: [bar(9)] });
    await f.flush();
    await f.flush();
    expect(got).toEqual([9]);
  });
});

describe('a jump', () => {
  const H = 3600;
  const D = 24 * H;
  /** A bar of an hour has its number as its price, one of a day the prices of its hours. */
  const market = (page = 1e9) => async (symbol: string, tf: string, q: { from?: number; to?: number }): Promise<BarsResponse> => {
    const size = tf === '1D' ? D : H;
    const [from, to] = [q.from ?? 0, q.to ?? 0];
    const all = Array.from({ length: Math.max(0, Math.floor(to / size) - Math.ceil(from / size) + 1) }, (_, i) => (Math.ceil(from / size) + i) * size);
    const t = all.slice(0, page);
    const first = t.map((x) => x / H);
    const last = t.map((x) => (x + size) / H - 1);
    return { symbol, tf, t, o: first, h: last, l: first, c: last, v: t.map(() => 1), more: true, newer: all.length > page };
  };
  const c = { symbol: 'A', tf: '1D', fine: '1h', session: undefined, adj: undefined };
  const highest = (l: Feed[]): number => Math.max(...l.flatMap((f) => f.bars.map((b) => b.h)));
  const spans = (l: Feed[]): Array<[number, number, number]> => l.map((f) => [f.size / H, f.bars[0].t / H, f.bars.length]);

  it('over whole bars takes them as they are, page by page', async () => {
    const l = await skipped(market(3), { ...c, lead: true }, 2 * D, 12 * D);
    expect(spans(l)).toEqual([[24, 48, 10]]);
  });
  it('from the middle of a bar to the middle of another knows nothing of the rest of them', async () => {
    const l = await skipped(market(), { ...c, lead: false }, 2 * D + 5 * H, 5 * D + 7 * H);
    expect(spans(l)).toEqual([[1, 53, 19], [24, 72, 2], [1, 120, 7]]);
    expect(highest(l)).toBe(5 * 24 + 6);
  });
  it('without smaller bars leaves out one that is not over', async () => {
    const l = await skipped(market(), { ...c, fine: '', lead: false }, 2 * D, 5 * D + 7 * H);
    expect(spans(l)).toEqual([[24, 48, 3]]);
  });
  it('inside one bar', async () => {
    const l = await skipped(market(), { ...c, lead: false }, 2 * D + 5 * H, 2 * D + 9 * H);
    expect(spans(l)).toEqual([[1, 53, 4]]);
  });
});
