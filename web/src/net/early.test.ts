// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { askEarly, forgetEarly, getState, putState, rememberBars, request, wasEarly } from './api';

const reply = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('asks for nothing early where nobody has seen a chart yet', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  askEarly();
  expect(fetch).not.toHaveBeenCalled();
});

it('uses an early answer once, and asks again when it was refused', async () => {
  const bars = '/api/bars?symbol=US%3AX&tf=1D&limit=500';
  let n = 0;
  const fetch = vi.fn((url: string) => Promise.resolve(url === bars && n++ === 0 ? reply(401, {}) : reply(200, { url })));
  vi.stubGlobal('fetch', fetch);
  rememberBars(bars);
  askEarly();
  expect(fetch).toHaveBeenCalledTimes(3);
  await getState();
  expect(fetch).toHaveBeenCalledTimes(3);
  await getState();
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(await request(bars)).toEqual({ url: bars });
  expect(fetch).toHaveBeenCalledTimes(5);
});

const bars = '/api/bars?symbol=US%3AX&tf=1D&limit=500';

it('says which answers are from before the live bars', async () => {
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(reply(200, { url }))));
  rememberBars(bars);
  expect(askEarly()).toBe(true);
  expect(wasEarly(await request<object>(bars))).toBe(true);
  expect(wasEarly(await request<object>(bars))).toBe(false);
});

it('keeps and asks for nothing once nobody is signed in', async () => {
  const fetch = vi.fn((url: string) => Promise.resolve(reply(200, { url })));
  vi.stubGlobal('fetch', fetch);
  rememberBars(bars);
  askEarly();
  forgetEarly();
  expect(localStorage).toHaveLength(0);
  expect(wasEarly(await request<object>(bars))).toBe(false); // it belongs to who was signed in before
  fetch.mockClear();
  expect(askEarly()).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it('does not hold on to a question nobody asks any more', async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
  rememberBars(bars);
  askEarly();
  const abort = new AbortController();
  const answer = request(bars, { signal: abort.signal });
  abort.abort();
  await expect(answer).rejects.toMatchObject({ name: 'AbortError' });
});

it('asks in the old order while something is being stored', async () => {
  let stored = (): void => undefined;
  vi.stubGlobal('fetch', vi.fn((_: string, init?: RequestInit) => new Promise<Response>((r) => {
    if (init?.method === 'PUT') stored = () => r(reply(200, {}));
    else r(reply(200, {}));
  })));
  rememberBars(bars);
  const save = putState({} as Parameters<typeof putState>[0], '');
  expect(askEarly()).toBe(false); // as a page that is loaded now
  stored();
  await save;
  expect(askEarly()).toBe(true);
});
