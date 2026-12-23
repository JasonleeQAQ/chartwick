import { describe, expect, it } from 'vitest';
import type { BarsQuery } from '../../net/api';
import type { BarsResponse } from '../../net/types';
import { Emitter } from '../../core/events';
import type { ChartController } from '../controller';
import { BarSource, ChunkCache } from './source';

const reply = (t: number[], more = true, newer = true): BarsResponse => ({
  symbol: 'X', tf: '1m', t, o: t, h: t, l: t, c: t, v: t.map(() => 1), more, newer,
});
const turn = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const SPAN = 7200 * 60;

describe('bar chunks', () => {
  it('asks once for a chunk, whoever needs it, and tells all when it came', async () => {
    const asked: BarsQuery[] = [];
    const cache = new ChunkCache((_s, _tf, q) => (asked.push(q), Promise.resolve(reply([q.from as number]))));
    let told = 0;
    expect(cache.chunk('X', '1m', {}, 3, 0, () => told++).loading).toBe(true);
    cache.chunk('X', '1m', {}, 3, 0, () => told++);
    await turn();
    expect(asked).toEqual([{ from: 3 * SPAN, to: 4 * SPAN - 1, limit: 20_000 }]);
    expect(told).toBe(2);
    expect(cache.chunk('X', '1m', {}, 3, 0, () => told++)).toMatchObject({ loading: false, bars: [{ time: 3 * SPAN, volume: 1 }] });
    await turn();
    expect(asked).toHaveLength(1);
  });
  it('remembers how far back a source goes', async () => {
    const cache = new ChunkCache((_s, _tf, q) => Promise.resolve(reply((q.from as number) < 5 * SPAN ? [] : [q.from as number], false)));
    cache.chunk('X', '1m', {}, 4, 0, () => undefined);
    await turn();
    expect(cache.floor('X|||1m')).toBe(5 * SPAN);
    expect(cache.floor('X|||5m')).toBe(0);
  });
  it('does not ask again at once after a failure', async () => {
    let n = 0;
    const cache = new ChunkCache(() => (n++, Promise.reject(new Error('down'))));
    cache.chunk('X', '1m', {}, 1, 0, () => undefined);
    await turn();
    expect(cache.chunk('X', '1m', {}, 1, 0, () => undefined)).toMatchObject({ failed: true, loading: false });
    expect(n).toBe(1);
  });
});

describe('bars of a chart', () => {
  type Src = { time: number; open: number; high: number; low: number; close: number; volume: number };
  const setup = (src: Src[], minutes: number[], more = true) => {
    const events = new Emitter<Record<string, unknown>>();
    const c = {
      symbol: 'X', tf: '30m', session: undefined, info: { kind: 'crypto' }, events,
      data: { allSourceBars: () => src, cutoffTime: null as number | null },
    };
    const cache = new ChunkCache((_s, _tf, q) =>
      Promise.resolve(reply(minutes.filter((m) => m >= (q.from as number) && m <= (q.to as number)), more, false)),
    );
    return { c, events, source: new BarSource(c as unknown as ChartController, cache) };
  };
  const half = (time: number, volume: number, close = 1): Src => ({ time, open: 1, high: 1, low: 1, close, volume });
  const T = 10 * SPAN;

  it('shows its own bars first, then the finer ones, then live volume on top without counting twice', async () => {
    const src = [half(T, 30), half(T + 1800, 2)];
    const minutes = Array.from({ length: 32 }, (_, i) => T + i * 60);
    const { events, source } = setup(src, minutes);
    let told = 0;
    source.onChange(() => told++);
    const first = source.get(T, 1e11);
    expect(first).toMatchObject({ tf: '30m', loading: true });
    expect(first.bars).toHaveLength(2);
    await turn();
    expect(told).toBe(1);
    const fine = source.get(T, 1e11);
    expect(fine).toMatchObject({ tf: '1m', loading: false });
    expect(fine.bars).toHaveLength(32);
    await new Promise((r) => setTimeout(r, 5));
    src[1] = half(T + 1800, 7, 3);
    events.emit('bars', { reason: 'live' });
    const live = source.get(T, 1e11);
    expect(live.bars.reduce((s, b) => s + b.volume, 0)).toBe(32 + 5);
    expect(live.bars.at(-1)).toMatchObject({ volume: 5, open: 1, close: 3, low: 1, high: 3 });
    // The same bar without new volume adds nothing.
    events.emit('bars', { reason: 'live' });
    expect(source.get(T, 1e11).bars).toHaveLength(33);
  });
  it('counts nothing twice where the finer bars begin in the middle of a coarser one', async () => {
    // Two half hours of 30; the minutes are kept from ten minutes into the second one on.
    const src = [half(T, 30), half(T + 1800, 30), half(T + 3600, 30)];
    const { source } = setup(src, Array.from({ length: 50 }, (_, i) => T + (40 + i) * 60), false);
    source.get(T, 1e11);
    await turn();
    const { bars } = source.get(T, 1e11);
    expect(bars.map((b) => b.time).slice(0, 3)).toEqual([T, T + 1800, T + 3600]);
    expect(bars.reduce((s, b) => s + b.volume, 0)).toBe(90);
  });
  it('gives nothing from after the replay position', async () => {
    const { c, source } = setup([half(T, 1), half(T + 1800, 1), half(T + 3600, 1)], Array.from({ length: 90 }, (_, i) => T + i * 60));
    source.get(T, 1e11);
    await turn();
    c.data.cutoffTime = T + 1800;
    expect(source.get(T, 1e11).bars.at(-1)?.time).toBe(T + 29 * 60);
  });
  it('says when a source has no volume', () => {
    expect(setup([half(T, 0), half(T + 1800, 0)], []).source.problem()).toBe('profile.noVolume');
    expect(setup([half(T, 0), half(T + 1800, 1)], []).source.problem()).toBe('');
  });
});
