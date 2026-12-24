import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { average, changeOf, cutTo, forgetSlow, pathsOf, SLOW, SmallCharts, type Bars } from './small-charts';
import { readLook, type Look } from './state';

const plain: Look = { on: false, span: '3M', shape: 'line', with: [], across: 0, down: 0 };

describe('the drawing of a small chart', () => {
  it('is a line from the left to the right, the lowest close at the bottom', () => {
    expect(pathsOf({ c: [1, 3, 2] }, 'line').line).toBe('M0.0 82.0L120.0 2.0L240.0 42.0');
    expect(pathsOf({ c: [5, 5] }, 'line').line).toBe('M0.0 42.0L240.0 42.0');
  });
  it('has candles that rise and fall in paths of their own', () => {
    const { up, down, line } = pathsOf({ o: [1, 3], h: [4, 4], l: [0, 1], c: [3, 2] }, 'candles');
    expect(line).toBeUndefined();
    expect(up?.match(/z/g)).toHaveLength(1);
    expect(down?.match(/z/g)).toHaveLength(1);
  });
  it('is a line where only closes came', () => {
    expect(pathsOf({ c: [1, 2] }, 'candles').line).toBeDefined();
  });
  it('has the volume below, and averages that end with the last bar', () => {
    const p = pathsOf({ c: [1, 2, 3, 4], v: [0, 5, 10, 5], lines: { 'sma.50': [2, 3], 'sma.200': [900, 901] } }, 'area');
    expect(p.area?.endsWith('z')).toBe(true);
    expect(p.volume?.match(/z/g)).toHaveLength(4);
    expect(p.lines[0]).toEqual({ id: 'sma.50', d: 'M160.0 55.3L240.0 28.7' });
    expect(p.line).toBe('M0.0 82.0L80.0 55.3L160.0 28.7L240.0 2.0');
  });
  it('makes of the days of other sources what the server makes of its own', () => {
    expect(average([1, 2, 3, 6], 2, 'sma')).toEqual([NaN, 1.5, 2.5, 4.5]);
    expect(average([1, 2, 3], 2, 'ema')[2]).toBeCloseTo(1.5 + (2 / 3) * 1.5);
    const t = Array.from({ length: 600 }, (_, i) => Date.UTC(2026, 11, 23) - (599 - i) * 86_400_000);
    const c = t.map((_, i) => i);
    const week = cutTo({ t, c, o: c, h: c, l: c, v: c.map(() => 1) }, { ...plain, span: '2Y', shape: 'candles', with: ['volume', 'sma.50'] });
    expect(week.c.length).toBe(73);
    expect([week.v?.[10], week.c[72], week.o?.[72], week.lines?.['sma.50'].at(-1)]).toEqual([7, 599, 597, 574.5]);
    const year = cutTo({ t, c }, { ...plain, span: 'YTD' });
    expect(year.c.length).toBe(358);
  });
  it('knows the change over the span', () => expect(changeOf({ c: [100, 90, 112.5] })).toBeCloseTo(12.5));
});

describe('how the result is shown', () => {
  it('takes what is stored if it is known', () => {
    expect(readLook({ on: true, span: '1Y', shape: 'candles', with: ['ema.50', 'x', 'volume'], across: 3, down: 9 })).toEqual({ on: true, span: '1Y', shape: 'candles', with: ['volume', 'ema.50'], across: 3, down: 0 });
    expect(readLook({ on: 'yes', span: '9Y', shape: 3 })).toEqual({ ...plain, with: ['volume', 'sma.50', 'sma.200'] });
    expect(readLook(undefined)).toEqual({ ...plain, with: ['volume', 'sma.50', 'sma.200'] });
  });
});

describe('the loading of small charts', () => {
  let asked: string[] = [];
  let now: Look = { ...plain, on: true };
  beforeEach(() => {
    asked = [];
    forgetSlow();
    now = { ...plain, on: true };
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      const u = new URL(url, 'http://x');
      const body = u.pathname.endsWith('charts')
        ? { charts: Object.fromEntries((u.searchParams.get('symbols') ?? '').split(',').filter((s) => s !== 'US:NEW').map((s) => [s, { c: [1, 2], from: '', to: '' }])) }
        : { c: [3, 4, 5] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks once for all that are seen, 60 at a time, and not again for what it has', async () => {
    const got = new Map<string, Bars | null>();
    const c = new SmallCharts(() => now, (s, b) => got.set(s, b));
    const all = Array.from({ length: 70 }, (_, i) => `US:A${i}`);
    c.show(all.slice(0, 10));
    c.show(all);
    await vi.advanceTimersByTimeAsync(500);
    expect(asked).toHaveLength(2);
    expect(got.size).toBe(70);
    c.show(all);
    await vi.advanceTimersByTimeAsync(500);
    expect(asked).toHaveLength(2);
  });
  it('asks for the bars of what the server has not kept', async () => {
    const c = new SmallCharts(() => now, () => undefined);
    c.show(['US:NEW', 'COIN:bitcoin']);
    await vi.advanceTimersByTimeAsync(900);
    expect(asked.filter((u) => u.includes('/api/bars'))).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(c.get('US:NEW')?.c).toEqual([3, 4, 5]);
    expect(c.get('COIN:bitcoin')?.c).toEqual([3, 4, 5]);
    expect(asked.filter((u) => u.includes('/api/bars') && u.includes('brief=1'))).toHaveLength(2);
  });
  it('goes through a thousand of another country without asking for them all', async () => {
    const c = new SmallCharts(() => now, () => undefined);
    for (let at = 0; at < 1000; at += 20) {
      c.show(Array.from({ length: 40 }, (_, i) => `KRX:${600000 + at + i}`));
      await vi.advanceTimersByTimeAsync(400);
    }
    expect(asked.length).toBeLessThan(5);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(asked.length).toBeGreaterThanOrEqual(38);
    c.show(Array.from({ length: 40 }, (_, i) => `KRX:${300000 + i}`));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked.length).toBeLessThanOrEqual(SLOW.most);
    await vi.advanceTimersByTimeAsync(SLOW.minute);
    expect(asked.length).toBeGreaterThan(SLOW.most);
  });
  it('leaves the source alone after some without an answer', async () => {
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      return Promise.resolve(new Response('{"error":"upstream error"}', { status: 502 }));
    });
    const c = new SmallCharts(() => now, () => undefined);
    c.show(Array.from({ length: 20 }, (_, i) => `KRX:0${1000 + i}`));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asked).toHaveLength(SLOW.fails);
  });
  it('comes again when the server says later, and calls nothing a failure', async () => {
    let no = 4;
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      return Promise.resolve(no-- > 0 ? new Response('{"error":"slowly","retryMs":5000}', { status: 429, headers: { 'Content-Type': 'application/json' } }) : new Response('{"c":[1,2]}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    });
    const c = new SmallCharts(() => now, () => undefined);
    c.show(['KRX:005930']);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(asked).toHaveLength(3);
    expect(c.get('KRX:005930')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(8000);
    expect(asked).toHaveLength(5);
    expect(c.get('KRX:005930')?.c).toEqual([1, 2]);
  });
  it('asks for nothing that is scrolled past', async () => {
    const c = new SmallCharts(() => now, () => undefined);
    c.show(['US:A']);
    await vi.advanceTimersByTimeAsync(50);
    c.show(['US:B']);
    await vi.advanceTimersByTimeAsync(500);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('US%3AB');
  });
  it('asks anew for another span, in weeks where days are too thin', async () => {
    const c = new SmallCharts(() => now, () => undefined);
    c.show(['US:A']);
    await vi.advanceTimersByTimeAsync(500);
    now = { ...plain, on: true, span: '1Y', shape: 'candles' };
    c.reset();
    expect(c.get('US:A')).toBeUndefined();
    c.show(['US:A']);
    await vi.advanceTimersByTimeAsync(500);
    expect(asked[1]).toContain('days=252&tf=1W&candles=1');
  });
});
