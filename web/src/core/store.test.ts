import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState } from '../net/types';
import { mergeState } from './merge';
import { normalizeState, Store } from './store';
import { takeUnsaved } from './unsaved-left';

const base: AppState = normalizeState({
  activeWatchlist: 'w1',
  watchlists: [
    { id: 'w1', name: 'One', sections: [{ name: 'A', symbols: [{ symbol: 'US:SPY' }] }] },
    { id: 'w2', name: 'Two', sections: [] },
  ],
  prefs: { theme: 'dark', width: 300 },
  activeLayout: 'l1',
});
const clone = (s: AppState): AppState => structuredClone(s);

describe('store', () => {
  let s: Store;
  const put = vi.fn(async (_: AppState) => undefined);

  beforeEach(() => {
    vi.useFakeTimers();
    put.mockReset();
    put.mockResolvedValue(undefined);
    s = new Store();
    s.useMerge(mergeState, takeUnsaved);
    s.init(clone(base), { put });
  });
  afterEach(() => vi.useRealTimers());

  it('updates immutably and keeps the identity of untouched parts', () => {
    const before = s.get();
    s.update((d) => void d.watchlists[1].sections.push({ name: 'B', symbols: [] }));
    expect(s.get()).not.toBe(before);
    expect(s.get().watchlists[0]).toBe(before.watchlists[0]);
    expect(before.watchlists[1].sections).toHaveLength(0);
  });

  it('tells a subscriber only about its own slice', () => {
    const seen: unknown[] = [];
    s.subscribe((x) => x.prefs.theme, (v) => seen.push(v));
    s.update((d) => void (d.prefs.width = 400));
    s.update((d) => void (d.prefs.theme = 'light'));
    s.update((d) => void (d.prefs.theme = 'light'));
    expect(seen).toEqual(['light']);
  });

  it('saves once for a burst of changes, and not at all without a change', async () => {
    s.update((d) => void (d.prefs.width = 1));
    s.update((d) => void (d.prefs.width = 2));
    await vi.advanceTimersByTimeAsync(300);
    expect(put).toHaveBeenCalledOnce();
    expect(put.mock.calls[0][0].prefs.width).toBe(2);
    s.update(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    expect(put).toHaveBeenCalledOnce();
  });

  it('sends a change again after a failed save', async () => {
    put.mockRejectedValueOnce(new Error('offline'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    s.update((d) => void (d.prefs.width = 1));
    await vi.advanceTimersByTimeAsync(300);
    s.update((d) => void (d.prefs.other = true));
    await vi.advanceTimersByTimeAsync(300);
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[1][0].prefs).toMatchObject({ width: 1, other: true });
  });

  it('keeps an unsaved local change when another tab saves something else', () => {
    s.update((d) => void (d.prefs.theme = 'light'));
    const remote = clone(base);
    remote.prefs.width = 500;
    remote.watchlists[0].name = 'Renamed';
    s.receive(remote);
    expect(s.get().prefs).toMatchObject({ theme: 'light', width: 500 });
    expect(s.get().watchlists[0].name).toBe('Renamed');
  });
});

describe('mergeState', () => {
  it('removes a pref that was deleted here', () => {
    const local = clone(base);
    delete local.prefs.width;
    expect(mergeState(base, local, clone(base)).prefs).toEqual({ theme: 'dark' });
  });

  it('merges watchlists one by one', () => {
    const local = clone(base);
    const remote = clone(base);
    local.watchlists[0].name = 'Mine';
    local.watchlists.push({ id: 'w3', name: 'Made here', sections: [] });
    remote.watchlists[1].name = 'Theirs';
    remote.watchlists.push({ id: 'w4', name: 'Made there', sections: [] });
    const names = (s: AppState): string[] => s.watchlists.map((w) => w.name);
    expect(names(mergeState(base, local, remote))).toEqual(['Mine', 'Theirs', 'Made here', 'Made there']);
  });

  it('keeps a list that was deleted here and changed there', () => {
    const local = clone(base);
    const remote = clone(base);
    local.watchlists.splice(0, 2);
    remote.watchlists[1].name = 'Changed';
    expect(mergeState(base, local, remote).watchlists.map((w) => w.name)).toEqual(['Changed']);
    const gone = clone(base);
    gone.watchlists.splice(0, 1);
    expect(mergeState(base, clone(base), gone).watchlists).toHaveLength(1);
    expect(mergeState(base, gone, clone(base)).watchlists).toHaveLength(1);
  });

  it('normalises missing parts', () => {
    expect(normalizeState({ watchlists: [{ id: 'a', name: 'a' } as never] })).toEqual({
      version: 2,
      activeWatchlist: '',
      watchlists: [{ id: 'a', name: 'a', sections: [] }],
      prefs: {},
      activeLayout: '',
    });
  });
});

/** A server like ours: refuses what is based on an old state and tells the other devices. */
class Server {
  private n = 1;
  state = clone(base);
  offline = new Set<string>();
  /** Devices whose later part has not loaded yet */
  slow = new Set<string>();
  /** The answer to the next save of this device is lost. */
  deaf = '';
  /** Each save that came, by device, and whether it was refused */
  readonly came: string[] = [];
  private readonly devices = new Map<string, Store>();
  get now(): AppState & { tag: string } {
    return { ...clone(this.state), tag: `e-${this.n}` };
  }
  device(id: string): Store {
    const s = new Store();
    if (!this.slow.has(id)) s.useMerge(mergeState, takeUnsaved);
    this.devices.set(id, s);
    s.init(this.now, {
      put: async (state, tag) => {
        if (this.offline.has(id)) throw new TypeError('Failed to fetch');
        this.came.push(tag === this.now.tag ? id : `${id} refused`);
        if (tag !== this.now.tag) throw Object.assign(new Error('stale'), { status: 409, body: { state: this.now } });
        this.state = clone(state);
        this.n++;
        for (const [k, d] of this.devices) if (k !== id && !this.offline.has(k)) d.receive(this.now);
        if (this.deaf === id) {
          this.deaf = '';
          throw new TypeError('Failed to fetch');
        }
        return this.now;
      },
    });
    return s;
  }
}
const symbols = (s: AppState): string => s.watchlists[0].sections.flatMap((x) => x.symbols.map((y) => y.symbol.slice(3))).join(' ');
const add = (s: Store, x: string): void => s.update((d) => void d.watchlists[0].sections[0].symbols.push({ symbol: `US:${x}` }));
const drop = (s: Store, x: string): void => s.update((d) => void (d.watchlists[0].sections[0].symbols = d.watchlists[0].sections[0].symbols.filter((y) => y.symbol !== `US:${x}`)));

describe('two devices', () => {
  let server: Server;
  let a: Store;
  let b: Store;
  beforeEach(() => {
    vi.useFakeTimers();
    server = new Server();
    a = server.device('a');
    b = server.device('b');
  });
  afterEach(() => vi.useRealTimers());
  const same = (want: string): void => expect([symbols(server.state), symbols(a.get()), symbols(b.get())]).toEqual([want, want, want]);

  it('both change one list at once', async () => {
    add(a, 'A');
    add(b, 'B');
    await vi.advanceTimersByTimeAsync(2000);
    expect(symbols(server.state).split(' ').sort()).toEqual(['A', 'B', 'SPY']);
    same(symbols(server.state));
  });

  it('a refused save is sent again only with what the other one has not done as well', async () => {
    vi.spyOn(b, 'receive').mockImplementation(() => undefined); // the word of the other one's save comes late
    const recent = (s: Store, x: string): void => s.update((d) => void (d.prefs.recent = [x]));
    recent(a, 'NVDA');
    recent(b, 'NVDA');
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.came).toEqual(['a', 'b refused']);
    expect([a.get(), b.get()]).toEqual([server.state, server.state]);
    expect(await b.saved()).toBe(true);
    server.came.length = 0;
    recent(a, 'MSFT');
    recent(b, 'MSFT');
    add(b, 'B');
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.came).toEqual(['a', 'b refused', 'b']);
    expect([server.state.prefs.recent, symbols(server.state)]).toEqual([['MSFT'], 'SPY B']);
  });

  it('one is offline, and saves by itself when it is back', async () => {
    server.offline.add('b');
    add(b, 'B');
    await vi.advanceTimersByTimeAsync(1000);
    add(a, 'A');
    drop(a, 'SPY');
    await vi.advanceTimersByTimeAsync(1000);
    expect(symbols(b.get())).toBe('SPY B');
    server.offline.clear();
    await vi.advanceTimersByTimeAsync(70_000);
    expect(symbols(server.state).split(' ').sort()).toEqual(['A', 'B']);
    same(symbols(server.state));
  });

  it('what is taken back after a lost answer stays away', async () => {
    server.deaf = 'b';
    add(b, 'B');
    await vi.advanceTimersByTimeAsync(300);
    expect(symbols(server.state)).toBe('SPY B');
    drop(b, 'B');
    await vi.advanceTimersByTimeAsync(10_000);
    same('SPY');
  });

  it('an old message that comes late changes nothing', async () => {
    const old = server.now;
    add(a, 'A');
    await vi.advanceTimersByTimeAsync(300);
    a.receive(old);
    await vi.advanceTimersByTimeAsync(300);
    same('SPY A');
  });

  it('waits with what others save until the later part is there', async () => {
    server.slow.add('c');
    const c = server.device('c');
    add(c, 'C');
    add(a, 'A');
    await vi.advanceTimersByTimeAsync(3000);
    expect(symbols(c.get())).toBe('SPY C');
    c.useMerge(mergeState, takeUnsaved);
    await vi.advanceTimersByTimeAsync(3000);
    expect(symbols(server.state).split(' ').sort()).toEqual(['A', 'C', 'SPY']);
    expect(symbols(c.get())).toBe(symbols(server.state));
  });
});
