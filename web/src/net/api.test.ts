import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runJob, type StrategyRun } from '../features/strategy/api';
import { putDoc, request } from './api';
import { normalizeState } from '../core/store';
import { askSession, broken, dropUnderway, outlives, putState } from './api-first';

const answer = (): Response => new Response('{"ok":true}', { status: 200 });
const state = normalizeState({});
const lost = (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch'));

afterEach(() => vi.unstubAllGlobals());

const server = (...replies: Array<() => Response | Promise<Response>>): ReturnType<typeof vi.fn> => {
  const f = vi.fn(async () => (replies.shift() ?? answer)());
  vi.stubGlobal('fetch', f);
  return f;
};

it('asks again when the network dropped a question', async () => {
  const f = server(lost, answer);
  await expect(request('/api/state')).resolves.toEqual({ ok: true });
  expect(f).toHaveBeenCalledTimes(2);
});

it('gives up after the second time', async () => {
  const f = server(lost, lost, answer);
  await expect(request('/api/state')).rejects.toThrow('Failed to fetch');
  expect(f).toHaveBeenCalledTimes(2);
});

it('never sends a change twice', async () => {
  const f = server(lost, answer);
  await expect(request('/api/paper/orders', { method: 'POST', body: '{}' })).rejects.toThrow();
  expect(f).toHaveBeenCalledTimes(1);
});

it('asks again for the report of a strategy, but never starts its job twice', async () => {
  const post = { method: 'POST', body: '{}' };
  const f = server(lost, answer);
  await expect(request('/api/strategy/report', post)).resolves.toEqual({ ok: true });
  expect(f).toHaveBeenCalledTimes(2);
  const g = server(lost, answer);
  const job = { kind: 'backtest' as const, run: {} as StrategyRun };
  await expect(runJob(job, new AbortController().signal, () => undefined)).rejects.toThrow('Failed to fetch');
  expect(g).toHaveBeenCalledTimes(1);
});

it('does not ask again for what was called off meanwhile', async () => {
  const stop = new AbortController();
  const f = server(lost, answer);
  const r = request('/api/bars', { signal: stop.signal });
  stop.abort();
  await expect(r).rejects.toMatchObject({ name: 'AbortError' });
  expect(f).toHaveBeenCalledTimes(1);
});

it('lets what is stored outlive the page, as far as the browser allows', async () => {
  const waiting: Array<(r: Response) => void> = [];
  const f = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>((ok) => waiting.push(ok)));
  vi.stubGlobal('fetch', f);
  const put = (size: number): Promise<unknown> => putDoc('layout', 'a', 1, 'x'.repeat(size));
  const kept = (): Array<boolean | undefined> => f.mock.calls.map(([, init]) => init.keepalive);
  const jobs = [put(100), put(40_000), put(40_000), put(70_000)];
  expect(kept()).toEqual([true, true, false, false]);
  waiting.forEach((ok) => ok(answer()));
  await Promise.all(jobs);
  void put(40_000);
  expect(kept().at(-1)).toBe(true);
});

it('knows what arrives also when the page is closed', async () => {
  const waiting: Array<(r: Response) => void> = [];
  vi.stubGlobal('fetch', () => new Promise<Response>((ok) => waiting.push(ok)));
  const [small, large, later] = [{ n: 1 }, { text: 'x'.repeat(70_000) }, { n: 1 }];
  const jobs = [putDoc('layout', 'a', 1, small), putDoc('drawings', 'b', 1, large), putState(state, 'e-1')];
  expect([small, large, later, state].map(outlives)).toEqual([true, false, false, true]);
  waiting.forEach((ok) => ok(answer()));
  await Promise.all(jobs);
  expect(outlives(small)).toBe(false);
});

/** Like the browser: nobody answers, and what is broken off fails with the reason. */
const silent = (_url: string, init?: RequestInit): Promise<Response> =>
  new Promise((_, no) => init?.signal?.addEventListener('abort', () => no(init.signal?.reason as Error)));

it('asks again at once what was on its way when the connection was lost, and fails what stores', async () => {
  vi.useFakeTimers();
  try {
    let there = false;
    const f = vi.fn((url: string, init?: RequestInit) => (there ? Promise.resolve(answer()) : silent(url, init)));
    vi.stubGlobal('fetch', f);
    const stop = new AbortController();
    const [bars, off, doc, order] = [
      request('/api/bars'),
      request('/api/news', { signal: stop.signal }),
      putDoc('layout', 'a', 1, 'x'),
      request('/api/paper/orders', { method: 'POST', body: '{}' }),
    ];
    const ended = vi.fn();
    order.then(ended, ended);
    dropUnderway(true); // only what stores
    await expect(doc).rejects.toThrow('the connection was lost');
    expect(f).toHaveBeenCalledTimes(4);
    stop.abort();
    await expect(off).rejects.toMatchObject({ name: 'AbortError' });
    there = true;
    dropUnderway();
    await vi.advanceTimersByTimeAsync(300);
    await expect(bars).resolves.toEqual({ ok: true });
    expect(f).toHaveBeenCalledTimes(5);
    expect(ended).not.toHaveBeenCalled(); // an order may have arrived: nobody sends it again, or says that it failed
  } finally {
    vi.useRealTimers();
  }
});

it('does not wait on a connection that is dead since a break, and has patience at other times', async () => {
  vi.useFakeTimers();
  try {
    // The browser still has two connections nobody is at the other end of.
    let dead = 2;
    const f = vi.fn((url: string, init?: RequestInit) => (dead-- > 0 ? silent(url, init) : Promise.resolve(answer())));
    vi.stubGlobal('fetch', f);
    broken(true);
    broken(false);
    const bars = request('/api/bars');
    await vi.advanceTimersByTimeAsync(13_000);
    await expect(bars).resolves.toEqual({ ok: true });
    expect(f).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(20_000);
    dead = 1;
    void request('/api/slow');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});

describe('the question whether the session goes on', () => {
  const says = (authenticated: boolean) => () => new Response(JSON.stringify({ authenticated }), { status: 200 });
  const signals: AbortSignal[] = [];
  const ask = (...replies: Array<(() => Response | Promise<Response>) | null>) => {
    signals.length = 0;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      signals.push(init.signal!);
      const reply = replies.shift();
      return reply ? Promise.resolve().then(reply) : silent(url, init);
    });
    const got: string[] = [];
    void askSession().then((a) => got.push(a));
    return got;
  };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('takes another connection each second while some are dead, and lets go of those', async () => {
    const got = ask(null, null, says(false));
    await vi.advanceTimersByTimeAsync(1999);
    expect(got).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toEqual(['out']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(signals.map((s) => s.aborted)).toEqual([true, true, true]);
  });

  it('is one request when the server answers or nobody is there', async () => {
    for (const [reply, want] of [[says(true), 'in'], [lost, 'none'], [() => new Response('', { status: 502 }), 'none']] as const) {
      const got = ask(reply);
      await vi.advanceTimersByTimeAsync(10_000);
      expect([got, signals.length]).toEqual([[want], 1]);
    }
  });

  it('ends without an answer after four seconds', async () => {
    const got = ask();
    await vi.advanceTimersByTimeAsync(3999);
    expect(got).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect([got, signals.length]).toEqual([['late'], 4]);
  });
});

it('waits as long as it takes where the live connection never comes', async () => {
  vi.useFakeTimers();
  try {
    const f = vi.fn(silent);
    vi.stubGlobal('fetch', f);
    broken(true);
    await vi.advanceTimersByTimeAsync(21_000);
    broken(true); // it is tried again and again
    request('/api/slow').catch(() => undefined);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f).toHaveBeenCalledTimes(1);
  } finally {
    broken(false);
    vi.useRealTimers();
  }
});
