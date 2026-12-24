// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DocsApi } from '../../core/docs';
import { ApiError } from '../../net/api';
import type { Doc } from '../../net/types';
import './messages';
import { Portfolios } from './store';
import type { Portfolio, Tx } from './types';

const buy = (id: string, more: Partial<Tx> = {}): Tx => ({ id, type: 'buy', date: '2025-03-14', seq: 1, symbol: 'US:AAPL', qty: '10', price: '172.35', ...more });
const EMPTY: Portfolio = { name: 'A', currency: 'USD', benchmark: '', cash: 'auto', riskFree: 0, createdAt: 1, txs: [] };

/** The server's documents, with its rules about revisions */
class Server {
  docs = new Map<string, Doc<unknown>>();
  revs = new Map<string, number>();
  down = false;
  /** How long the list takes; for ever is Infinity */
  slow = 0;
  puts = 0;
  private tabs: Array<{ api: DocsApi; fn: ((id: string, rev: number, remote: boolean) => void) | null }> = [];

  tab(name: string): Portfolios {
    const me: (typeof this.tabs)[number] = { api: this.api(() => me), fn: null };
    this.tabs.push(me);
    return new Portfolios(me.api, (fn) => ((me.fn = fn), () => (me.fn = null)), name);
  }
  private tell(from: unknown, id: string, rev: number): void {
    for (const x of this.tabs) if (x !== from) x.fn?.(id, rev, true);
  }
  private api(me: () => unknown): DocsApi {
    const net = async (): Promise<void> => {
      await new Promise((ok) => setTimeout(ok, 20));
      if (this.down) throw new TypeError('no connection');
    };
    return {
      list: async <T>() => (await net(), await this.wait(), structuredClone(Array.from(this.docs.values())) as Doc<T>[]),
      get: async <T>(_: string, id: string) => {
        await net();
        const d = this.docs.get(id);
        if (!d) throw new ApiError(404, 'not found');
        return structuredClone(d) as Doc<T>;
      },
      put: async <T>(_: string, id: string, rev: number, data: T) => {
        await net();
        this.puts++;
        const cur = this.docs.get(id);
        if ((cur?.rev ?? 0) !== rev) throw new ApiError(409, 'conflict', undefined, { doc: cur ? structuredClone(cur) : null });
        const next = { id, rev: (this.revs.get(id) ?? 0) + 1, updatedAt: 1, data: structuredClone(data) };
        this.revs.set(id, next.rev);
        this.docs.set(id, next);
        this.tell(me(), id, next.rev);
        return next as Doc<T>;
      },
      del: async (_, id) => {
        await net();
        this.docs.delete(id);
        this.revs.set(id, (this.revs.get(id) ?? 0) + 1);
        this.tell(me(), id, 0);
      },
    };
  }
  private wait(): Promise<void> {
    return new Promise((ok) => (this.slow === 0 ? ok() : this.slow < Infinity && setTimeout(ok, this.slow)));
  }
  ids(id: string): string[] {
    return ((this.docs.get(id)?.data as Portfolio | undefined)?.txs ?? []).map((x) => x.id).sort();
  }
}

let server: Server;
const tabs: Portfolios[] = [];
const open = async (name: string): Promise<Portfolios> => {
  const p = server.tab(name);
  tabs.push(p);
  void p.load().catch(() => undefined);
  await vi.advanceTimersByTimeAsync(50);
  return p;
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  server = new Server();
});
afterEach(() => {
  tabs.splice(0).forEach((x) => x.stop());
  vi.useRealTimers();
});

it('two tabs that enter at the same time lose nothing', async () => {
  const a = await open('a');
  const id = a.create(EMPTY);
  await vi.advanceTimersByTimeAsync(100);
  const b = await open('b');
  for (let i = 0; i < 20; i++) {
    a.change(id, [{ op: 'put', tx: buy(`a${i}`) }], 'x');
    b.change(id, [{ op: 'put', tx: buy(`b${i}`) }], 'x');
    await vi.advanceTimersByTimeAsync(i * 3);
  }
  await vi.advanceTimersByTimeAsync(3000);
  expect(server.ids(id)).toHaveLength(40);
  expect(a.get(id)?.txs.map((x) => x.id).sort()).toEqual(server.ids(id));
  expect(b.get(id)?.txs.map((x) => x.id).sort()).toEqual(server.ids(id));
  expect(a.waiting() || b.waiting()).toBe(false);
  expect(a.revOf(id)).toBe(b.revOf(id));
});

it('undo takes back the own change and leaves that of another tab', async () => {
  const a = await open('a');
  const id = a.create({ ...EMPTY, txs: [buy('t')] });
  await vi.advanceTimersByTimeAsync(100);
  const b = await open('b');
  const undo = a.change(id, [{ op: 'edit', id: 't', patch: { qty: '99' }, was: buy('t') }], 'x');
  await vi.advanceTimersByTimeAsync(100);
  b.change(id, [{ op: 'edit', id: 't', patch: { note: 'b' }, was: b.get(id)?.txs[0] as Tx }], 'x');
  await vi.advanceTimersByTimeAsync(100);
  undo?.();
  await vi.advanceTimersByTimeAsync(100);
  expect(b.get(id)?.txs).toEqual([buy('t', { note: 'b' })]);
});

it('without a connection entries wait, also for the next page', async () => {
  const a = await open('a');
  const id = a.create(EMPTY);
  await vi.advanceTimersByTimeAsync(100);
  server.down = true;
  a.change(id, [{ op: 'put', tx: buy('late') }], 'x');
  await vi.advanceTimersByTimeAsync(100);
  expect(a.offline && a.waiting() && a.revOf(id) === 0).toBe(true);
  window.dispatchEvent(new Event('pagehide'));
  a.stop();
  server.down = false;
  const b = await open('b');
  expect(b.get(id)?.txs.map((x) => x.id)).toEqual(['late']);
  await vi.advanceTimersByTimeAsync(100);
  expect(server.ids(id)).toEqual(['late']);
  expect(localStorage).toHaveLength(0);
});

it('comes back by itself', async () => {
  const a = await open('a');
  server.down = true;
  const id = a.create({ ...EMPTY, txs: [buy('t')] });
  await vi.advanceTimersByTimeAsync(3000);
  server.down = false;
  await vi.advanceTimersByTimeAsync(5000);
  expect(server.ids(id)).toEqual(['t']);
  expect(a.offline).toBe(false);
});

it('what is entered in one that another tab removes brings it back, whole', async () => {
  const a = await open('a');
  const id = a.create({ ...EMPTY, txs: [buy('t')] });
  await vi.advanceTimersByTimeAsync(100);
  const b = await open('b');
  void b.remove(id);
  a.change(id, [{ op: 'put', tx: buy('u') }], 'x');
  await vi.advanceTimersByTimeAsync(500);
  expect(server.ids(id)).toEqual(['t', 'u']);
  expect(b.get(id)?.txs).toHaveLength(2);
});

it('one that is removed while it is stored stays removed', async () => {
  const a = await open('a');
  const id = a.create(EMPTY);
  void a.remove(id);
  await vi.advanceTimersByTimeAsync(500);
  expect(server.docs.size).toBe(0);
  expect(a.list()).toHaveLength(0);
});

it('before signing out everything is sent, also what a closed tab left; without a connection it stays', async () => {
  const a = await open('a');
  const id = a.create(EMPTY);
  await vi.advanceTimersByTimeAsync(100);
  server.down = true;
  a.change(id, [{ op: 'put', tx: buy('late') }], 'x');
  window.dispatchEvent(new Event('pagehide'));
  a.stop();

  const b = server.tab('b'); // which has not opened its portfolios
  tabs.push(b);
  let done = false;
  void b.saved().then(
    () => (done = true),
    () => (done = true),
  );
  await vi.advanceTimersByTimeAsync(3100);
  expect(done).toBe(true);
  expect(localStorage).toHaveLength(1);

  server.down = false;
  void b.saved();
  await vi.advanceTimersByTimeAsync(1000);
  expect(server.ids(id)).toEqual(['late']);
  expect(localStorage).toHaveLength(0);
});

const kept = (): string[] => Object.keys(localStorage);
/** A portfolio on the server and a closed tab that could not send a change of it */
const closedTab = async (): Promise<string> => {
  const a = await open('a');
  const id = a.create(EMPTY);
  await vi.advanceTimersByTimeAsync(100);
  server.down = true;
  a.change(id, [{ op: 'put', tx: buy('late') }], 'x');
  window.dispatchEvent(new Event('pagehide'));
  a.stop();
  server.down = false;
  return id;
};
const saved = async (p: Portfolios, ms: number): Promise<unknown> => {
  let is: unknown = 'waits';
  void p.saved().then((x) => (is = x), () => (is = 'failed'));
  await vi.advanceTimersByTimeAsync(ms);
  return is;
};

it('signing out while the list is late loses nothing of a closed tab, and does not say that all is sent', async () => {
  const id = await closedTab();
  server.slow = 5000;
  const b = server.tab('b');
  tabs.push(b);
  expect(await saved(b, 3200)).toBe(false);
  expect(kept()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(3000); // the user stays, and the list comes
  expect(server.ids(id)).toEqual(['late']);
  expect(kept()).toEqual([]);
});

it.each([
  ['hangs', () => (server.slow = Infinity)],
  ['fails', () => (server.down = true)],
])('signing out while the list %s loses nothing of a closed tab', async (_, fault) => {
  await closedTab();
  fault();
  const b = server.tab('b');
  tabs.push(b);
  expect(await saved(b, 3200)).toBe(false);
  expect(kept()).toHaveLength(1);
});

it('signing out is quick when nothing is left, and asks for nothing', async () => {
  server.slow = Infinity;
  const b = server.tab('b');
  tabs.push(b);
  expect(await saved(b, 0)).toBe(true);
});

it('signing out waits for another tab that is there, and leaves it its changes', async () => {
  const a = await open('a');
  const id = a.create(EMPTY);
  await vi.advanceTimersByTimeAsync(100);
  const b = await open('b');
  server.down = true;
  a.change(id, [{ op: 'put', tx: buy('of a') }], 'x');
  await vi.advanceTimersByTimeAsync(100);
  expect(await saved(b, 3200)).toBe(false);
  expect(kept()).toHaveLength(1);
  server.down = false;
  expect(await saved(b, 5000)).toBe(true);
  expect(server.ids(id)).toEqual(['of a']);
});

it('signed in again without a reload, the changes of before are there and are sent with the next', async () => {
  const a = await open('a');
  const id = a.create(EMPTY);
  await vi.advanceTimersByTimeAsync(100);
  server.down = true;
  a.change(id, [{ op: 'put', tx: buy('before') }], 'x');
  await vi.advanceTimersByTimeAsync(100);
  a.stop();
  server.down = false;
  server.slow = 200;
  void a.load();
  const other = a.create({ ...EMPTY, name: 'B' }); // before the list is here
  await vi.advanceTimersByTimeAsync(1000);
  expect(a.get(id)?.txs.map((x) => x.id)).toEqual(['before']);
  a.change(id, [{ op: 'put', tx: buy('after') }], 'x');
  await vi.advanceTimersByTimeAsync(1000);
  expect(server.ids(id)).toEqual(['after', 'before']);
  expect(server.docs.has(other)).toBe(true);
  expect(kept()).toEqual([]);
});

it('keeps the changes of a portfolio that was deleted elsewhere, and says that they are left', async () => {
  const id = await closedTab();
  const raw = JSON.parse(localStorage.getItem(kept()[0] as string) as string) as { items: unknown[] };
  raw.items.push({ id: 'p-new', first: { ...EMPTY, name: 'New' }, ops: [] });
  localStorage.setItem(kept()[0] as string, JSON.stringify(raw));
  server.docs.delete(id);
  const b = await open('b');
  await vi.advanceTimersByTimeAsync(100);
  expect(server.docs.has('p-new')).toBe(true); // what has a place is sent
  expect(await saved(b, 3200)).toBe(false);
  expect(kept()).toHaveLength(1);
  expect(localStorage.getItem(kept()[0] as string)).toContain(id);
  expect(localStorage.getItem(kept()[0] as string)).not.toContain('p-new');
});

it('stopped while a change is on its way, as for another language, the portfolio is not deleted', async () => {
  const a = await open('a');
  const id = a.create(EMPTY);
  await vi.advanceTimersByTimeAsync(100);
  a.change(id, [{ op: 'put', tx: buy('t') }], 'x');
  await vi.advanceTimersByTimeAsync(5);
  a.stop();
  await vi.advanceTimersByTimeAsync(100);
  expect(server.ids(id)).toEqual(['t']);
  void a.load();
  await vi.advanceTimersByTimeAsync(100);
  expect(server.ids(id)).toEqual(['t']);
  expect(kept()).toEqual([]);
});

it('without room in the browser the changes are in the page only, and signing out knows it', async () => {
  const none = (): never => {
    throw new Error('no storage');
  };
  vi.stubGlobal('localStorage', new Proxy({}, { get: () => none, ownKeys: none }));
  try {
    const a = await open('a');
    const id = a.create(EMPTY);
    await vi.advanceTimersByTimeAsync(100);
    server.down = true;
    a.change(id, [{ op: 'put', tx: buy('late') }], 'x');
    expect(await saved(a, 3200)).toBe(false);
    server.down = false;
    expect(await saved(a, 3200)).toBe(true);
    expect(server.ids(id)).toEqual(['late']);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('one that cannot be removed keeps the changes it had, also for the next page', async () => {
  const a = await open('a');
  const id = a.create(EMPTY);
  await vi.advanceTimersByTimeAsync(100);
  server.down = true;
  a.change(id, [{ op: 'put', tx: buy('late') }], 'x');
  void a.remove(id);
  await vi.advanceTimersByTimeAsync(100);
  expect(a.get(id)?.txs).toHaveLength(1);
  expect(localStorage.getItem(kept()[0] ?? '')).toContain('late');
});

it.each([0, 5, 19, 21, 30, 45])('removed and brought back %i ms later while a change is on its way, page and server have the same', async (gap) => {
  const a = await open('a');
  const id = a.create(EMPTY);
  await vi.advanceTimersByTimeAsync(100);
  a.change(id, [{ op: 'put', tx: buy('one') }], 'x');
  await vi.advanceTimersByTimeAsync(5);
  a.change(id, [{ op: 'put', tx: buy('two') }], 'x');
  const data = a.get(id) as Portfolio;
  void a.remove(id, false);
  await vi.advanceTimersByTimeAsync(gap);
  (a as unknown as { add(id: string, d: Portfolio): void }).add(id, data);
  a.change(id, [{ op: 'put', tx: buy('three') }], 'x');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(server.ids(id)).toEqual(['one', 'three', 'two']);
  expect(a.get(id)?.txs).toHaveLength(3);
  expect(a.waiting()).toBe(false);
});

it('stopped at any moment of a save, nothing is lost and nothing deleted', async () => {
  for (let ms = 0; ms <= 130; ms += 3) {
    localStorage.clear();
    server = new Server();
    const a = await open(`s${ms}`);
    const id = a.create(EMPTY);
    a.change(id, [{ op: 'put', tx: buy('one') }], 'x');
    void a.saved().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(ms);
    a.stop();
    void a.load().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(5000);
    expect([ms, server.ids(id), a.waiting(), kept()]).toEqual([ms, ['one'], false, []]);
  }
});

it('what has no portfolio any more is gone after signing out all the same, and is not asked about again', async () => {
  const id = await closedTab();
  server.docs.delete(id);
  const b = await open('b');
  expect(await saved(b, 3200)).toBe(false);
  b.stop();
  (await import('../../core/unsent')).unsent.forget(); // "Sign out and lose it"
  const c = await open('c');
  await vi.advanceTimersByTimeAsync(200_000);
  expect(kept()).toEqual([]);
  expect(await saved(c, 100)).toBe(true);
});

it('says since when a change of a closed tab waits, so that it is not sent after a month', async () => {
  const a = await open('a');
  const id = a.create(EMPTY);
  await vi.advanceTimersByTimeAsync(100);
  server.down = true;
  a.change(id, [{ op: 'put', tx: buy('late') }], 'x');
  window.dispatchEvent(new Event('pagehide'));
  a.stop();
  await vi.advanceTimersByTimeAsync(100);
  server.down = false;
  const { unsent } = await import('../../core/unsent');
  vi.setSystemTime(Date.now() + 29 * 86_400_000);
  unsent.sweep();
  expect(kept()).toHaveLength(1);
  vi.setSystemTime(Date.now() + 2 * 86_400_000);
  unsent.sweep();
  expect(kept()).toEqual([]);
  await open('b');
  await vi.advanceTimersByTimeAsync(5000);
  expect(server.ids(id)).toEqual([]);
});
