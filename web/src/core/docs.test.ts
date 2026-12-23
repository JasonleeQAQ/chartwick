import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../net/api';
import type { Doc, DocKind } from '../net/types';
import { DocStore, type DocsApi } from './docs';

/** In-memory document store with the server's rules (contract section 4). */
class FakeServer implements DocsApi {
  docs = new Map<string, Doc<unknown>>();
  puts = 0;
  gate: Promise<void> | null = null;
  list = async <T>(kind: DocKind): Promise<Doc<T>[]> =>
    [...this.docs].filter(([k]) => k.startsWith(`${kind}/`)).map(([, d]) => d as Doc<T>);
  get = async <T>(kind: DocKind, id: string): Promise<Doc<T>> => {
    const d = this.docs.get(`${kind}/${id}`);
    if (!d) throw new ApiError(404, 'not found');
    return d as Doc<T>;
  };
  put = async <T>(kind: DocKind, id: string, rev: number, data: T): Promise<Doc<T>> => {
    this.puts++;
    if (this.gate) await this.gate;
    const cur = this.docs.get(`${kind}/${id}`);
    if ((cur?.rev ?? 0) !== rev) {
      throw new ApiError(409, 'conflict', undefined, { doc: cur ?? null });
    }
    const next = { id, rev: rev + 1, updatedAt: 1, data: structuredClone(data) };
    this.docs.set(`${kind}/${id}`, next);
    return next;
  };
  del = async (kind: DocKind, id: string): Promise<void> => {
    if (!this.docs.delete(`${kind}/${id}`)) throw new ApiError(404, 'not found');
  };
}

describe('document store client', () => {
  let server: FakeServer;
  let store: DocStore;

  beforeEach(() => {
    vi.useFakeTimers();
    server = new FakeServer();
    store = new DocStore(server, 'me');
  });
  afterEach(() => vi.useRealTimers());

  it('creates, reads and lists', async () => {
    const p = store.put('note', 'a', { text: 'hi' });
    await vi.runAllTimersAsync();
    expect((await p).rev).toBe(1);
    expect((await store.get<{ text: string }>('note', 'a'))?.data.text).toBe('hi');
    expect(await store.get('note', 'zz')).toBeNull();
    expect(await store.list('note')).toHaveLength(1);
  });

  it('coalesces a burst into one write that resolves every caller', async () => {
    const all = [1, 2, 3].map((n) => store.put('note', 'a', { n }, { debounceMs: 200 }));
    expect(store.isDirty('note', 'a')).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
    const docs = await Promise.all(all);
    expect(server.puts).toBe(1);
    expect(docs.map((d) => d.data.n)).toEqual([3, 3, 3]);
    expect(store.isDirty('note', 'a')).toBe(false);
  });

  it('never overlaps two writes of one document', async () => {
    let open!: () => void;
    server.gate = new Promise((r) => (open = r));
    void store.put('note', 'a', { n: 1 });
    await vi.advanceTimersByTimeAsync(1);
    const second = store.put('note', 'a', { n: 2 });
    await vi.advanceTimersByTimeAsync(50);
    expect(server.puts).toBe(1);
    server.gate = null;
    open();
    await vi.runAllTimersAsync();
    expect((await second).rev).toBe(2);
    expect(server.docs.get('note/a')?.data).toEqual({ n: 2 });
  });

  it('merges with the server version on a conflict and retries once', async () => {
    void store.put('note', 'a', { mine: 1 });
    await vi.runAllTimersAsync();
    server.docs.set('note/a', { id: 'a', rev: 7, updatedAt: 2, data: { theirs: 1 } });
    const p = store.put('note', 'a', { mine: 2 } as Record<string, number>, {
      merge: (srv, mine) => ({ ...srv, ...mine }),
    });
    await vi.runAllTimersAsync();
    expect(await p).toMatchObject({ rev: 8, data: { theirs: 1, mine: 2 } });
  });

  it('lets the local version win without a merge function', async () => {
    server.docs.set('note/a', { id: 'a', rev: 3, updatedAt: 2, data: { theirs: 1 } });
    const p = store.put('note', 'a', { mine: 2 });
    await vi.runAllTimersAsync();
    expect((await p).rev).toBe(4);
    expect(server.docs.get('note/a')?.data).toEqual({ mine: 2 });
  });

  it('writes the document again when it was deleted elsewhere', async () => {
    void store.put('note', 'a', { n: 1 });
    await vi.runAllTimersAsync();
    server.docs.clear();
    const p = store.put('note', 'a', { n: 2 });
    await vi.runAllTimersAsync();
    expect((await p).rev).toBe(1);
  });

  it('rejects on a second conflict and on other errors', async () => {
    server.put = async () => {
      throw new ApiError(409, 'conflict', undefined, { doc: { id: 'a', rev: 9, data: {} } });
    };
    const p = store.put('note', 'a', {});
    const failed = expect(p).rejects.toThrow('conflict');
    await vi.runAllTimersAsync();
    await failed;
    expect(store.isDirty('note', 'a')).toBe(false);
  });

  it('reports remote changes, but not the echo of its own', async () => {
    const seen: unknown[] = [];
    store.onChange('note', (id, rev, remote) => seen.push([id, rev, remote]));
    void store.put('note', 'a', { n: 1 });
    await vi.runAllTimersAsync();
    store.receive({ type: 'doc_changed', kind: 'note', id: 'a', rev: 1, clientId: 'me' });
    store.receive({ type: 'doc_changed', kind: 'note', id: 'a', rev: 2, clientId: 'other' });
    store.receive({ type: 'doc_changed', kind: 'note', id: 'a', rev: 2, deleted: true });
    store.receive({ type: 'doc_changed', kind: 'layout', id: 'a', rev: 2 });
    expect(seen).toEqual([
      ['a', 1, false],
      ['a', 2, true],
      ['a', 0, true],
    ]);
  });

  it('flushes waiting writes and cancels them on delete', async () => {
    void store.put('note', 'a', { n: 1 }, { debounceMs: 5000 });
    await store.flush();
    expect(server.puts).toBe(1);
    const gone = store.put('note', 'a', { n: 2 }, { debounceMs: 5000 });
    const failed = expect(gone).rejects.toThrow('deleted');
    await store.del('note', 'a');
    await failed;
    await vi.runAllTimersAsync();
    expect(server.puts).toBe(1);
  });

  it('before the page goes, sends also what was changed while the last write was on its way', async () => {
    let open!: () => void;
    server.gate = new Promise((r) => (open = r));
    void store.put('layout', 'a', { n: 1 });
    await vi.advanceTimersByTimeAsync(1);
    void store.put('layout', 'a', { n: 2 }, { debounceMs: 5000 });
    const saved = store.saved().then((ok) => (store.reset(), ok)); // as the page does
    await vi.advanceTimersByTimeAsync(100);
    server.gate = null;
    open();
    await vi.advanceTimersByTimeAsync(200);
    expect(await saved).toBe(true);
    expect(server.docs.get('layout/a')?.data).toEqual({ n: 2 });
  });

  it('says when something did not reach the server, until it has', async () => {
    const { put } = server;
    server.put = () => Promise.reject(new TypeError('no connection'));
    for (const kind of ['drawings', 'note'] as const) void store.put(kind, 'a', { n: 1 }).catch(() => undefined);
    const lost = store.saved();
    await vi.advanceTimersByTimeAsync(100);
    expect(await lost).toBe(false);
    server.put = put;
    void store.put('drawings', 'a', { n: 1 });
    const saved = store.saved();
    await vi.advanceTimersByTimeAsync(100);
    expect(await saved).toBe(true); // the note is still on screen, where its writer was told

    // On its way when the page is to go, it counts: its window goes too.
    server.put = () => new Promise((_, no) => setTimeout(() => no(new TypeError('no connection')), 50));
    void store.put('note', 'c', { n: 1 }).catch(() => undefined);
    const note = store.saved();
    await vi.advanceTimersByTimeAsync(200);
    expect(await note).toBe(false);
    server.put = put;

    server.gate = new Promise(() => undefined);
    void store.put('layout', 'b', { n: 1 });
    const hangs = store.saved();
    await vi.advanceTimersByTimeAsync(3100);
    expect(await hangs).toBe(false);
  });

  it('sends once more what failed, but not over what somebody else has stored since', async () => {
    const { put } = server;
    server.put = () => Promise.reject(new TypeError('no connection'));
    for (const id of ['a', 'b']) void store.put('layout', id, { name: 'mine' }).catch(() => undefined);
    await vi.runAllTimersAsync();
    server.put = put;
    server.docs.set('layout/b', { id: 'b', rev: 4, updatedAt: 2, data: { name: 'theirs' } });
    const saved = store.saved();
    await vi.advanceTimersByTimeAsync(100);
    expect(await saved).toBe(true);
    expect(server.docs.get('layout/a')?.data).toEqual({ name: 'mine' });
    expect(server.docs.get('layout/b')?.data).toEqual({ name: 'theirs' });
    const { puts } = server;
    expect(await store.saved()).toBe(true);
    expect(server.puts).toBe(puts);
  });
});
