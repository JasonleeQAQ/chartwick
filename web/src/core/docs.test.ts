// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../net/api';
import type { Doc, DocKind } from '../net/types';
import { DocStore, type DocsApi } from './docs';
import { catchUp, missed, recover, Resender } from './docs-later';
import { mergeValue } from './merge-value';
import { recoverDrawings } from '../drawing/model';
import { waiting } from './waiting';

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
    const next = { id, rev: rev + 1, updatedAt: Date.now() / 1000, data: structuredClone(data) };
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
    store.useKeeper(new Resender(store));
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    waiting.parts.clear();
  });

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
    await vi.advanceTimersByTimeAsync(100);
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

  const cut = (): (() => void) => {
    const { put, list, get } = server;
    const no = (): Promise<never> => Promise.reject(new TypeError('no connection'));
    Object.assign(server, { put: no, list: no, get: no });
    return () => void Object.assign(server, { put, list, get });
  };
  const kept = (): number => Object.keys(localStorage).length;
  const waits = (): unknown[] => Array.from(waiting.parts.values());
  type Fields = Record<string, unknown>;
  const three = (base: Fields) => (theirs: Fields, mine: Fields) => mergeValue(base, mine, theirs) as Fields;

  it('sends a layout again by itself until the server has it, and keeps it in the browser meanwhile', async () => {
    const back = cut();
    const told: unknown[] = [];
    store.onChange('layout', (id, _rev, remote) => told.push([id, remote]));
    void store.put('layout', 'a', { n: 1 }).catch(() => undefined);
    void store.put('note', 'a', { n: 1 }).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(20_000);
    expect([kept(), waits()]).toEqual([1, [expect.any(TypeError)]]); // whoever wrote the note was told
    back();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.docs.get('layout/a')?.data).toEqual({ n: 1 });
    expect([kept(), waits(), server.puts]).toEqual([0, [], 1]);
    expect(told).toContainEqual(['a', true]); // its page was told that it failed
  });

  it('keeps also what has failed before the part that keeps it was loaded', async () => {
    const early = new DocStore(server, 'early');
    const back = cut();
    void early.put('drawings', 'a', { n: 1 }).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    expect(kept()).toBe(0);
    early.useKeeper(new Resender(early));
    expect(kept()).toBe(1);
    back();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([kept(), server.docs.size]).toEqual([0, 1]);
  });

  it('does not send again what the server will never take, nor what was given up', async () => {
    const { put } = server;
    server.put = () => Promise.reject(new ApiError(413, 'too large'));
    void store.put('layout', 'a', { n: 1 }).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    expect([kept(), waits()]).toEqual([0, []]);
    server.put = () => Promise.reject(new ApiError(500, 'disk'));
    void store.put('layout', 'b', { n: 1 }).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    expect(kept()).toBe(1);
    store.giveUp('layout', 'b');
    expect([kept(), waits()]).toEqual([0, []]);
    server.put = put;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(server.docs.size).toBe(0);
  });

  it('a save that others came before twice in a row is merged and sent again by itself', async () => {
    const { put } = server;
    let others = 0;
    server.put = async (kind, id, rev, data) => {
      if (others < 2) server.docs.set('drawings/a', { id: 'a', rev: ++others, updatedAt: 1, data: { [`other${others}`]: 1 } });
      return put(kind, id, rev, data);
    };
    const merge = (theirs: Fields, mine: Fields): Fields => ({ ...theirs, ...mine });
    let error: unknown;
    store.put('drawings', 'a', { mine: 1 } as Fields, { merge }).catch((e: unknown) => (error = e));
    await vi.advanceTimersByTimeAsync(100);
    expect([(error as ApiError).status, kept(), waits()]).toEqual([409, 1, [expect.any(ApiError)]]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect([server.docs.get('drawings/a')?.data, kept(), waits()]).toEqual([{ other2: 1, mine: 1 }, 0, []]);
  });

  it('a layout that waits is merged with what it has seen of others meanwhile', async () => {
    server.docs.set('layout/a', { id: 'a', rev: 1, updatedAt: 1, data: { tf: 'D', name: 'old' } });
    await store.list('layout');
    const back = cut();
    const merge = three({ tf: 'D', name: 'old' });
    void store.put('layout', 'a', { tf: 'h', name: 'old' } as Fields, { merge }).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    back();
    server.docs.set('layout/a', { id: 'a', rev: 2, updatedAt: 1, data: { tf: 'D', name: 'new' } });
    await store.get('layout', 'a');
    await store.list('layout');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.docs.get('layout/a')).toMatchObject({ rev: 3, data: { tf: 'h', name: 'new' } });
  });

  it('what was changed while a write was merged on its way has the part of the others too', async () => {
    server.docs.set('layout/a', { id: 'a', rev: 1, updatedAt: 1, data: { tf: 'D', name: 'old' } });
    await store.list('layout');
    server.docs.set('layout/a', { id: 'a', rev: 2, updatedAt: 1, data: { tf: 'D', name: 'new' } });
    let open!: () => void;
    server.gate = new Promise((r) => (open = r));
    const merge = three({ tf: 'D', name: 'old' });
    void store.put('layout', 'a', { tf: 'h', name: 'old' } as Fields, { merge });
    await vi.advanceTimersByTimeAsync(1);
    const last = store.put('layout', 'a', { tf: 'm', name: 'old' } as Fields, { merge });
    server.gate = null;
    open();
    await vi.advanceTimersByTimeAsync(100);
    expect((await last).data).toEqual({ tf: 'm', name: 'new' });
    expect(server.docs.get('layout/a')?.data).toEqual({ tf: 'm', name: 'new' });
  });

  it('drawings that were merged on their way go on from that: the next write is not refused', async () => {
    server.docs.set('drawings/a', { id: 'a', rev: 1, updatedAt: 1, data: ['old'] });
    await store.list('drawings');
    server.docs.set('drawings/a', { id: 'a', rev: 2, updatedAt: 1, data: ['old', 'theirs'] });
    let open!: () => void;
    server.gate = new Promise((r) => (open = r));
    const merge = (theirs: string[], mine: string[]): string[] => [...new Set([...theirs, ...mine])];
    void store.put('drawings', 'a', ['old', 'one'], { merge });
    await vi.advanceTimersByTimeAsync(1);
    void store.put('drawings', 'a', ['old', 'one', 'two'], { merge });
    server.gate = null;
    open();
    await vi.advanceTimersByTimeAsync(100);
    expect(server.docs.get('drawings/a')).toMatchObject({ rev: 4, data: ['old', 'theirs', 'one', 'two'] });
    expect(server.puts).toBe(3);
  });

  it('the next page sends what a closed one could not, merged, and only once', async () => {
    const base = { tf: 'D', name: 'old', type: 'bars' };
    server.docs.set('layout/a', { id: 'a', rev: 1, updatedAt: 1, data: base });
    const back = cut();
    void store.put('layout', 'a', { ...base, tf: 'h', type: 'line' }, { base }).catch(() => undefined);
    void store.put('layout', 'new', { name: 'mine' }, { debounceMs: 5000 }).catch(() => undefined);
    void store.flush();
    store.reset(); // the page is gone before anybody has answered
    await vi.advanceTimersByTimeAsync(100);
    expect(kept()).toBe(2);
    const next = new DocStore(server, 'next');
    const seen: string[] = [];
    next.onChange('layout', (id, _rev, remote) => remote && seen.push(id));
    const how = { layout: (theirs: unknown, mine: unknown, was: unknown, newer: boolean) => (newer ? mergeValue(was, theirs, mine) : mergeValue(was, mine, theirs)) };
    await recover(next, how);
    expect(kept()).toBe(2); // still no connection
    back();
    // Somebody has changed the interval since, which counts, and the name.
    server.docs.set('layout/a', { id: 'a', rev: 2, updatedAt: Date.now() / 1000 + 60, data: { ...base, tf: 'm', name: 'new' } });
    await recover(next, how);
    expect(server.docs.get('layout/a')?.data).toEqual({ tf: 'm', name: 'new', type: 'line' });
    expect(server.docs.get('layout/new')?.data).toEqual({ name: 'mine' });
    expect([kept(), seen.sort()]).toEqual([0, ['a', 'new']]);
    const { puts } = server;
    await recover(next, how);
    expect(server.puts).toBe(puts);
  });

  it('what is brought back while the same is being stored: refused, read again, and sent once more only if something is missing', async () => {
    const base = { tf: 'D', type: 'bars' };
    const how = { layout: (theirs: unknown, mine: unknown, was: unknown) => mergeValue(was, mine, theirs) };
    const put = server.put;
    for (const [other, puts] of [[{ tf: 'h', type: 'line' }, 1], [{ tf: 'D', type: 'area', name: 'x' }, 2]] as const) {
      server.docs.set('layout/a', { id: 'a', rev: 1, updatedAt: 1, data: base });
      const back = cut();
      void store.put('layout', 'a', { tf: 'h', type: 'line' }, { base }).catch(() => undefined);
      void store.flush();
      store.reset();
      await vi.advanceTimersByTimeAsync(100);
      back();
      expect(kept()).toBe(1);
      server.puts = 0;
      server.put = async (kind, id, rev, data) => {
        server.put = put;
        server.docs.set('layout/a', { id: 'a', rev: 2, updatedAt: 1, data: other });
        return put(kind, id, rev, data);
      };
      await recover(new DocStore(server, 'next'), how);
      expect(server.docs.get('layout/a')?.data).toEqual({ ...other, tf: 'h', type: 'line' });
      expect([server.puts, kept()]).toEqual([puts, 0]);
    }
  });

  it('after a break tells of what was changed, made and deleted meanwhile, once', async () => {
    for (const id of ['same', 'changed', 'gone']) server.docs.set(`note/${id}`, { id, rev: 1, updatedAt: 1, data: {} });
    await store.list('note');
    const seen: unknown[] = [];
    store.onChange('note', (id, rev, remote) => {
      seen.push([id, rev, remote]);
      if (rev > 0) void store.get('note', id);
    });
    const others = vi.fn();
    const off = missed.on('docs', others);
    server.docs.set('note/changed', { id: 'changed', rev: 2, updatedAt: 1, data: {} });
    server.docs.set('note/made', { id: 'made', rev: 1, updatedAt: 1, data: {} });
    server.docs.delete('note/gone');
    await catchUp(store);
    expect(seen).toEqual([['changed', 2, true], ['made', 1, true], ['gone', 0, true]]);
    await catchUp(store);
    expect(seen).toHaveLength(3);
    expect(others).toHaveBeenCalledTimes(2);
    off();
  });

  it('does not tell that something is gone, or changed, which was stored after it had asked', async () => {
    server.docs.set('layout/a', { id: 'a', rev: 1, updatedAt: 1, data: { n: 1 } });
    await store.list('layout');
    const back = cut();
    for (const id of ['a', 'made']) void store.put('layout', id, { n: 2 }).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    back();
    const seen: unknown[] = [];
    store.onChange('layout', (id, rev, remote) => remote && seen.push([id, rev]));
    // The answer was written before the two were stored, and is here after it.
    const early = await server.list('layout');
    server.list = async <T>(): Promise<Doc<T>[]> => {
      await new Promise((r) => setTimeout(r, 500));
      return early as Doc<T>[];
    };
    const caught = catchUp(store);
    store.saved();
    await vi.advanceTimersByTimeAsync(1000);
    await caught;
    expect(seen).toEqual([['a', 2], ['made', 1]]); // of what had failed: it is stored now
    expect(server.docs.size).toBe(2);
  });

  it('sends again by itself what was refused twice because others were faster', async () => {
    let others = 3;
    const { put } = server;
    server.put = async (kind, id, rev, data) => {
      if (others-- > 0) server.docs.set('layout/a', { id: 'a', rev: rev + 1, updatedAt: 1, data: { name: `other ${others}` } });
      return put(kind, id, rev, data);
    };
    void store.put('layout', 'a', { tf: 'h' }, { merge: (theirs: Fields, mine: Fields) => ({ ...theirs, ...mine }) }).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(100);
    expect([server.docs.get('layout/a')?.data, waits()]).toEqual([{ name: 'other 1' }, [expect.any(ApiError)]]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(server.docs.get('layout/a')?.data).toEqual({ tf: 'h', name: 'other 0' });
    expect([kept(), waits()]).toEqual([0, []]);
  });

  describe('a page that was closed right after a change', () => {
    const base = { tf: 'D', type: 'bars', sma: true };
    const how = { layout: (theirs: unknown, mine: unknown, was: unknown, newer: boolean) => (newer ? mergeValue(was, theirs, mine) : mergeValue(was, mine, theirs)) };
    let up: boolean;
    /** It has sent its last changes, and is gone before anybody has answered. */
    const close = async (): Promise<void> => {
      up = true;
      store.useKeeper(new Resender(store, () => up));
      server.docs.set('layout/a', { id: 'a', rev: 1, updatedAt: 1, data: base });
      await store.list('layout');
      void store.put('layout', 'a', { ...base, tf: 'h', sma: false }, { base, debounceMs: 900 }).catch(() => undefined);
      void store.put('layout', 'new', { name: 'mine' }, { debounceMs: 900 }).catch(() => undefined);
    };
    const open = async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(86_400_000);
      await recover(new DocStore(server, 'next'), how);
      expect(kept()).toBe(0);
    };

    it('what arrived is not done once more on what others did after it', async () => {
      await close();
      void store.flush();
      store.reset();
      await vi.advanceTimersByTimeAsync(100);
      expect([kept(), server.docs.get('layout/a')?.rev]).toEqual([2, 2]);
      // Days later another device has put the indicator back and the interval, in two steps.
      const theirs = { id: 'a', rev: 4, updatedAt: Date.now() / 1000 + 3600, data: { ...base, type: 'line' } };
      server.docs.set('layout/a', theirs);
      await open();
      expect(server.docs.get('layout/a')).toEqual(theirs);
    });

    it('what was deleted since does not come back', async () => {
      await close();
      void store.flush();
      store.reset();
      await vi.advanceTimersByTimeAsync(100);
      server.docs.delete('layout/a');
      await open();
      expect([...server.docs.keys()]).toEqual(['layout/new']);
    });

    it.each(['without a connection', 'after it had failed'])('%s it is brought back, also to where it was deleted', async (when) => {
      await close();
      const back = cut();
      if (when === 'without a connection') up = false;
      else await vi.advanceTimersByTimeAsync(1000);
      void store.flush();
      store.reset();
      await vi.advanceTimersByTimeAsync(100);
      back();
      server.docs.delete('layout/a');
      await open();
      expect([...server.docs.keys()].sort()).toEqual(['layout/a', 'layout/new']);
    });

    it('what was not sent any more is brought back, though others have stored twice since', async () => {
      await close();
      const onWay: unknown[] = [];
      store.useKeeper(new Resender(store, (x) => onWay.includes(x)));
      server.put = (_kind, _id, _rev, data) => (onWay.push(data), new Promise(() => undefined)); // nobody answers
      await vi.advanceTimersByTimeAsync(1000);
      void store.put('layout', 'a', { ...base, tf: 'm' }, { base, debounceMs: 900 }).catch(() => undefined);
      void store.flush();
      store.reset();
      const { docs } = server;
      server = Object.assign(new FakeServer(), { docs });
      server.docs.set('layout/a', { id: 'a', rev: 3, updatedAt: Date.now() / 1000 + 60, data: { ...base, type: 'line' } });
      await open();
      expect(server.docs.get('layout/a')?.data).toEqual({ ...base, tf: 'm', type: 'line' });
    });

    it.each(['while a write was merged on its way', 'before what it was merged with was on screen'])('what was changed %s is brought back, though others have stored since', async (when) => {
      const during = when.startsWith('while');
      store.useKeeper(new Resender(store, () => true));
      server.docs.set('layout/a', { id: 'a', rev: 1, updatedAt: 1, data: base });
      await store.list('layout');
      server.docs.set('layout/a', { id: 'a', rev: 2, updatedAt: 1, data: { ...base, type: 'line' } });
      const merge = (theirs: unknown, mine: unknown, was?: unknown): unknown => mergeValue(was, mine, theirs);
      let go!: () => void;
      server.gate = new Promise((r) => (go = r));
      const one = store.put('layout', 'a', { ...base, tf: 'h' }, { base, merge: merge as never });
      const two = (): void => void store.put('layout', 'a', { ...base, tf: 'm' }, { base: { ...base, tf: 'h' }, merge: merge as never }).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1);
      if (during) two();
      server.gate = null;
      go();
      const { rev } = await one;
      server.gate = new Promise(() => undefined); // the server refuses the next one when nobody listens any more
      if (!during) {
        store.merged('layout', 'a', rev);
        two();
      }
      await vi.advanceTimersByTimeAsync(1);
      void store.flush();
      store.reset();
      server.gate = null;
      server.docs.set('layout/a', { id: 'a', rev: rev + 1, updatedAt: Date.now() / 1000 + 60, data: { ...base, tf: 'h', type: 'line', sma: false } });
      await open();
      expect(server.docs.get('layout/a')?.data).toEqual({ tf: 'm', type: 'line', sma: false });
    });

    it('a drawing that never arrived is not lost, whatever others have stored since', async () => {
      const drawn = (...ids: string[]): unknown => ({ v: 1, items: ids.map((id) => ({ id, tool: 'trend', pane: 'main', points: [{ t: 1, p: 1 }, { t: 2, p: 2 }], style: {}, z: 1, createdAt: 1, mod: 5 })) });
      up = true;
      store.useKeeper(new Resender(store, () => up)); // the connection is dead without anybody knowing
      server.docs.set('drawings/a', { id: 'a', rev: 1, updatedAt: 1, data: drawn('old') });
      await store.list('drawings');
      const back = cut();
      void store.put('drawings', 'a', drawn('old', 'mine')).catch(() => undefined);
      void store.flush();
      store.reset();
      back();
      server.docs.set('drawings/a', { id: 'a', rev: 3, updatedAt: Date.now() / 1000 + 60, data: drawn('old', 'other', 'third') });
      await vi.advanceTimersByTimeAsync(86_400_000);
      await recover(new DocStore(server, 'next'), { drawings: recoverDrawings });
      expect((server.docs.get('drawings/a')?.data as { items: Array<{ id: string }> }).items.map((x) => x.id).sort()).toEqual(['mine', 'old', 'other', 'third']);
      expect(kept()).toBe(0);
    });
  });

  it('what lay in the browser for a month is not sent any more', async () => {
    cut();
    void store.put('layout', 'a', { n: 1 }).catch(() => undefined);
    void store.flush();
    store.reset();
    await vi.advanceTimersByTimeAsync(29 * 86_400_000);
    await recover(new DocStore(server, 'next'), { layout: (theirs) => theirs });
    expect(kept()).toBe(1);
    await vi.advanceTimersByTimeAsync(2 * 86_400_000);
    await recover(new DocStore(server, 'next'), { layout: (theirs) => theirs });
    expect(kept()).toBe(0);
  });
});
