import { describe, expect, it, vi } from 'vitest';
import { DocStore, type Doc, type DocsApi } from '../core/docs';
import { ApiError } from '../net/api';
import { UndoStack } from '../core/undo';
import { Books, type Change } from './book';
import type { Drawing, DrawingsDoc } from './model';

/** The server's document store, shared by several tabs. */
class Server {
  docs = new Map<string, Doc<unknown>>();
  tabs: DocStore[] = [];
  tab(name: string): Books {
    const api: DocsApi = {
      list: async () => [],
      ids: async () => Array.from(this.docs.keys()),
      get: async <T,>(_k: string, id: string) => {
        const d = this.docs.get(id);
        if (!d) throw new ApiError(404, 'no such document');
        return structuredClone(d) as Doc<T>;
      },
      put: async <T,>(_k: string, id: string, rev: number, data: T) => {
        const cur = this.docs.get(id);
        if ((cur?.rev ?? 0) !== rev) throw new ApiError(409, 'conflict', undefined, { doc: cur ? structuredClone(cur) : null });
        const next = { id, rev: rev + 1, updatedAt: 0, data: structuredClone(data) };
        this.docs.set(id, next);
        for (const t of this.tabs) t.receive({ type: 'doc_changed', kind: 'drawings', id, rev: next.rev, clientId: name } as never);
        return structuredClone(next) as Doc<T>;
      },
      del: async () => undefined,
    };
    const store = new DocStore(api, name);
    this.tabs.push(store);
    return new Books(store);
  }
  ids = (): string[] => ((this.docs.get('x')?.data as DrawingsDoc | undefined)?.items ?? []).map((i) => i.id).sort();
}

const d = (id: string, over: Partial<Drawing> = {}): Drawing => ({ id, tool: 'ray', pane: 'main', points: [{ t: 1, p: 1 }], style: {}, z: 0, createdAt: 0, ...over });
const add = (x: Drawing): Change => ({ doc: 'x', id: x.id, before: null, after: x });
const settle = (): Promise<void> => vi.advanceTimersByTimeAsync(3000).then(() => undefined);

describe('Books', () => {
  it('joins with the server when it only learns of the other tab from a refused write', async () => {
    vi.useFakeTimers();
    const server = new Server();
    const [a, b] = [server.tab('a'), server.tab('b')];
    server.tabs.length = 0;
    a.open('x');
    b.open('x');
    await settle();
    a.commit([add(d('a1'))]);
    await settle();
    b.commit([add(d('b1'))]);
    await settle();
    expect(server.ids()).toEqual(['a1', 'b1']);
    expect(Array.from(b.open('x').items.keys()).sort()).toEqual(['a1', 'b1']);
    vi.useRealTimers();
  });

  it('keeps what is no drawing until the user removes it', async () => {
    vi.useFakeTimers();
    const server = new Server();
    const [a, b] = [server.tab('a'), server.tab('b')];
    const strange = [{ id: 'later', tool: 5 }, 'text', { points: [] }];
    server.docs.set('x', { id: 'x', rev: 1, updatedAt: 0, data: { v: 1, items: [d('a1'), ...strange, null] } });
    a.open('x');
    b.open('x');
    await settle();
    expect(a.open('x').unread).toEqual(strange);
    a.commit([add(d('a2'))]);
    await settle();
    const items = (): unknown[] => (server.docs.get('x')?.data as DrawingsDoc).items;
    expect(items()).toEqual([expect.objectContaining({ id: 'a1' }), expect.objectContaining({ id: 'a2' }), ...strange]);
    a.removeUnread('x', a.open('x').unread.slice(0, 2));
    await settle();
    expect(items().slice(2)).toEqual([strange[2]]);
    // The other tab does not bring them back.
    b.commit([add(d('b1'))]);
    await settle();
    expect(a.open('x').unread).toEqual([strange[2]]);
    expect(items().slice(3)).toEqual([strange[2]]);
    vi.useRealTimers();
  });

  it('stores, undoes and redoes', async () => {
    vi.useFakeTimers();
    const server = new Server();
    const a = server.tab('a');
    const stack = new UndoStack();
    a.open('x');
    a.commit([add(d('1')), add(d('2'))], { stack, label: 'add' });
    await settle();
    expect(server.ids()).toEqual(['1', '2']);
    stack.undo();
    expect(a.open('x').items.size).toBe(0);
    await settle();
    expect(server.ids()).toEqual([]);
    stack.redo();
    await settle();
    expect(server.ids()).toEqual(['1', '2']);
    vi.useRealTimers();
  });

  it('two tabs that draw at the same time keep both drawings, and a removal stays removed', async () => {
    vi.useFakeTimers();
    const server = new Server();
    const [a, b] = [server.tab('a'), server.tab('b')];
    a.open('x');
    b.open('x');
    await settle();
    a.commit([add(d('a1'))]);
    b.commit([add(d('b1'))]);
    await settle();
    expect(server.ids()).toEqual(['a1', 'b1']);
    for (const t of [a, b]) expect(Array.from(t.open('x').items.keys()).sort()).toEqual(['a1', 'b1']);
    // b moves its own drawing while a removes the other one.
    const own = b.open('x').items.get('b1') as Drawing;
    a.commit([{ doc: 'x', id: 'a1', before: d('a1'), after: null }]);
    b.commit([{ doc: 'x', id: 'b1', before: own, after: { ...own, points: [{ t: 9, p: 9 }] } }]);
    await settle();
    expect(server.ids()).toEqual(['b1']);
    for (const t of [a, b]) {
      expect(Array.from(t.open('x').items.keys())).toEqual(['b1']);
      expect(t.open('x').items.get('b1')?.points[0].t).toBe(9);
    }
    vi.useRealTimers();
  });

  it('catches up after the connection was gone', async () => {
    vi.useFakeTimers();
    const server = new Server();
    const [a, b] = [server.tab('a'), server.tab('b')];
    server.tabs.length = 0;
    a.open('x');
    b.open('x');
    await settle();
    a.commit([add(d('a1'))]);
    await settle();
    expect(b.open('x').items.size).toBe(0);
    b.reload();
    await settle();
    expect(b.open('x').items.has('a1')).toBe(true);
    vi.useRealTimers();
  });

  it('neither stores a preview nor loses it to another tab', async () => {
    vi.useFakeTimers();
    const server = new Server();
    const [a, b] = [server.tab('a'), server.tab('b')];
    a.open('x');
    b.open('x');
    a.commit([add(d('1'))]);
    await settle();
    const orig = a.open('x').items.get('1') as Drawing;
    a.preview('x', [{ ...orig, points: [{ t: 5, p: 5 }] }]);
    b.commit([add(d('2'))]);
    a.commit([add(d('3'))]);
    await settle();
    expect((server.docs.get('x')?.data as DrawingsDoc).items.find((i) => i.id === '1')?.points[0].t).toBe(1);
    expect(a.open('x').items.get('1')?.points[0].t).toBe(5);
    expect(a.open('x').items.has('2')).toBe(true);
    expect(b.open('x').items.get('1')?.points[0].t).toBe(1);
    a.drop('x');
    expect(a.open('x').items.get('1')?.points[0].t).toBe(1);
    vi.useRealTimers();
  });
});
