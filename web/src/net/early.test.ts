// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { askEarly, getState, rememberBars, request } from './api';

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
