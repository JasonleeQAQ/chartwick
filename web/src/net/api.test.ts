import { afterEach, expect, it, vi } from 'vitest';
import { runJob, type StrategyRun } from '../features/strategy/api';
import { putDoc, request } from './api';

const answer = (): Response => new Response('{"ok":true}', { status: 200 });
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
