import { describe, expect, it } from 'vitest';
import type { Bar, BarsResponse } from '../../net/types';
import { commonGrain, firstTime, grainsOf, ReplayFeed, stepBefore, type FetchBars } from './feed';

const T0 = 1_700_000_100 - (1_700_000_100 % 300);
const minutes: Bar[] = Array.from({ length: 3000 }, (_, i) => ({ time: T0 + i * 60, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 1 }));

function group(size: number): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < minutes.length; i += size) {
    const p = minutes.slice(i, i + size);
    out.push({ time: p[0].time, open: p[0].open, high: Math.max(...p.map((b) => b.high)), low: Math.min(...p.map((b) => b.low)), close: p[p.length - 1].close, volume: p.length });
  }
  return out;
}

const server = (asked: string[] = [], without: string[] = []): FetchBars => async (_symbol, tf, q) => {
  asked.push(`${tf} ${JSON.stringify(q)}`);
  const all = without.includes(tf) ? [] : group(parseInt(tf, 10));
  let list = all.filter((b) => (!q.before || b.time < q.before) && (!q.from || b.time >= q.from) && (!q.to || b.time <= q.to));
  const n = list.length;
  list = q.from ? list.slice(0, q.limit) : list.slice(-(q.limit ?? 500));
  return {
    symbol: 'X', tf, more: false, newer: q.from !== undefined && n > list.length,
    t: list.map((b) => b.time), o: list.map((b) => b.open), h: list.map((b) => b.high), l: list.map((b) => b.low), c: list.map((b) => b.close), v: list.map((b) => b.volume),
  } as BarsResponse;
};

const make = (tf: string, grain: string, fetch = server()): ReplayFeed => new ReplayFeed(fetch, 'X', tf, undefined, grain, () => 2e9);

describe('ReplayFeed', () => {
  it('goes bar by bar', async () => {
    const f = make('5m', '5m');
    const start = T0 + 600;
    await f.ensure(start);
    const next = f.nextTime(start);
    expect(next).toEqual({ time: start + 300, coarse: false });
    expect(f.until(start + 300, start - 300).map((b) => b.time)).toEqual([start - 300, start]);
    expect(f.until(start + 299, start - 300).map((b) => b.time)).toEqual([start - 300]);
  });

  it('builds a bar from smaller ones, and it ends as the real one', async () => {
    const f = make('5m', '1m');
    await f.ensure(T0 + 600);
    let time = T0 + 600;
    for (let i = 1; i <= 5; i++) {
      time = f.nextTime(time)!.time;
      expect(time).toBe(T0 + 600 + i * 60);
      const [b] = f.until(time, T0 + 600);
      expect(b).toMatchObject({ time: T0 + 600, open: 110, close: 109.5 + i, high: 110 + i, low: 109, volume: i });
      expect(f.open).toBe(i < 5 ? T0 + 600 : undefined);
    }
    expect(f.steps(T0 + 600, T0 + 720)).toMatchObject({ size: 60, bars: [{ time: T0 + 600 }, { time: T0 + 660 }] });
  });

  it('knows a bar it begins inside of from its opening on', async () => {
    // 16:40 into a bar of 20 hours: more minutes than one answer holds
    const f = make('1200m', '1m');
    const time = T0 + 72_000 + 60_000;
    await f.ensure(time);
    expect(f.until(time, T0 + 72_000)).toEqual([{ time: T0 + 72_000, open: 1300, high: 2300, low: 1299, close: 2299.5, volume: 1000 }]);
    const later = make('1200m', '1m');
    await later.ensure(T0 + 72_000 + 66_000);
    expect(later.until(T0 + 72_000 + 66_000, T0 + 72_000)).toMatchObject([{ open: 1300, high: 2400, volume: 1100 }]);
  });

  it('keeps the small bars of a long one until it is over', async () => {
    const f = make('3000m', '1m');
    let time = T0 + 60;
    for (let i = 0; i < 2500; i++) {
      await f.ensure(time);
      time = f.nextTime(time)!.time;
    }
    expect(f.until(time, T0)).toMatchObject([{ open: 100, low: 99, volume: 2501 }]);
  });

  it('knows the step before, and which day the last bar was', async () => {
    expect(await stepBefore(server(), 'X', '5m', undefined, T0 + 900)).toBe(T0 + 600);
    expect(await stepBefore(server(), 'X', '5m', undefined, T0 + 300)).toBeNull();
    const f = make('5m', '1m');
    await f.ensure(T0 + 600);
    expect(f.lastDay(T0 + 720)).toBeNull();
    // Friday and Monday: when Monday opens Friday's bar is over, and it is still Friday.
    const friday = 1_796_394_600;
    const days = [friday - 86_400, friday, friday + 3 * 86_400];
    const fetch: FetchBars = async (_s, tf, q) => {
      const t = days.filter((d) => (q.from ? d >= q.from : d < q.before!));
      return { symbol: 'X', tf, more: false, newer: false, t, o: t, h: t, l: t, c: t, v: t } as BarsResponse;
    };
    const d = make('1D', '1D', fetch);
    await d.ensure(friday);
    expect(d.nextTime(friday)?.time).toBe(friday + 3 * 86_400);
    expect(d.lastDay(friday + 3 * 86_400)).toBe(friday);
  });

  it('takes whole bars where there are no small ones, and never half of one', async () => {
    const f = make('5m', '1m', server([], ['1m']));
    await f.ensure(T0 + 600);
    expect(f.nextTime(T0 + 600)).toEqual({ time: T0 + 900, coarse: true });
    expect(f.until(T0 + 720, T0 + 300).map((b) => b.time)).toEqual([T0 + 300]);
  });

  it('steps over a night without an empty step', async () => {
    const night = (b: Bar): Bar => (b.time >= T0 + 720 ? { ...b, time: b.time + 50_000 } : b);
    const fetch: FetchBars = async (sym, tf, q) => {
      const cut = tf === '5m' ? group(5) : minutes;
      const list = (tf === '5m' ? [...cut.slice(0, 2), { ...cut[2], close: 111.5 }, ...cut.slice(3).map(night)] : cut.map(night)).filter((b) => (q.from ? b.time >= q.from : b.time < q.before!));
      return { ...(await server()(sym, tf, { from: 1, limit: 1 })), newer: false, t: list.map((b) => b.time), o: list.map((b) => b.open), h: list.map((b) => b.high), l: list.map((b) => b.low), c: list.map((b) => b.close), v: list.map((b) => b.volume) };
    };
    const f = make('5m', '1m', fetch);
    await f.ensure(T0 + 660);
    expect(f.nextTime(T0 + 660)).toEqual({ time: T0 + 720, coarse: false });
    // 12:00 is the last minute of the day; the bar would go on until 15:00.
    expect(f.nextTime(T0 + 720)).toEqual({ time: T0 + 720 + 50_000 + 60, coarse: false });
  });

  it('fetches ahead before it runs dry, and stops at the end', async () => {
    const asked: string[] = [];
    const f = make('1m', '1m', server(asked));
    let time = T0 + 60;
    let n = 0;
    for (;;) {
      await f.ensure(time);
      const next = f.nextTime(time);
      if (!next) break;
      time = next.time;
      n++;
    }
    expect(n).toBe(2999);
    expect(asked.length).toBe(4);
  });
});

it('grainsOf', () => {
  expect(grainsOf('1m')).toEqual([]);
  expect(grainsOf('15m')).toEqual(['1m', '3m', '5m']);
  expect(grainsOf('1D')).toEqual(['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h']);
  expect(grainsOf('1W')).toEqual(['1D']);
  expect(grainsOf('30s')).toEqual(['1s', '5s', '10s', '15s']);
});

it('charts of several intervals go on by the longest step that suits all', () => {
  expect(commonGrain(['1D', '5m', '1h'])).toBe('5m');
  expect(commonGrain(['5m'])).toBe('5m');
  expect(commonGrain(['15m', '10m'])).toBe('5m');
  expect(commonGrain(['17m', '2m'])).toBe('1m');
  expect(commonGrain(['1W', '1D'])).toBe('1D');
  // Weeks are not made of minutes here: the shortest leads.
  expect(commonGrain(['1W', '5m'])).toBe('5m');
});

describe('the first bar there is', () => {
  const at = (first: number, last: number, size: number, refuse = false) => {
    let asked = 0;
    const fetch: FetchBars = async (_s, tf, q) => {
      asked++;
      const end = Math.min(q.to ?? last, last);
      if (end < first && refuse) throw new Error('out of range');
      const n = end < first ? 0 : Math.floor((end - first) / size) + 1;
      const k = Math.min(n, q.limit ?? 500);
      const t = Array.from({ length: k }, (_, i) => first + (n - k + i) * size);
      return { symbol: 'X', tf, more: n > k, t, o: t, h: t, l: t, c: t, v: t } as BarsResponse;
    };
    return { fetch, count: () => asked };
  };
  const now = 1_797_000_000;

  it('is found with few requests, whether the source is silent or refuses', async () => {
    for (const refuse of [false, true]) {
      const deep = at(1_500_000_000, now, 60, refuse);
      expect(await firstTime(deep.fetch, 'X', '1m', undefined, now)).toBe(1_500_000_000);
      expect(deep.count()).toBeLessThan(24);
    }
  });
  it('is there at once when all bars fit, and null without any', async () => {
    const few = at(now - 3000, now, 60);
    expect(await firstTime(few.fetch, 'X', '1m', undefined, now)).toBe(now - 3000);
    expect(few.count()).toBe(1);
    expect(await firstTime(at(now + 1, now, 60).fetch, 'X', '1m', undefined, now)).toBeNull();
  });
});
