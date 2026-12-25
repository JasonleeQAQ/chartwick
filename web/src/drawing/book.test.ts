// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocStore, type Doc, type DocsApi } from '../core/docs';
import { recover, Resender } from '../core/docs-later';
import { ApiError } from '../net/api';
import { UndoStack } from '../core/undo';
import './tools';
import { Books, type Change } from './book';
import { recoverDrawings, type Drawing, type DrawingsDoc } from './model';

/** The server's document store, shared by several tabs. */
class Server {
  docs = new Map<string, Doc<unknown>>();
  tabs: DocStore[] = [];
  /** Answers nothing but errors */
  down = false;
  /** So long is a document on its way to the page. */
  slow = 0;
  private held: Promise<void> | null = null;
  /** Writes wait until they are let go. */
  hold(): () => void {
    let go = (): void => undefined;
    this.held = new Promise((ok) => (go = ok));
    return () => {
      this.held = null;
      go();
    };
  }
  private up = (): void => {
    if (this.down) throw new ApiError(502, 'no answer');
  };
  tab(name: string): Books {
    const api: DocsApi = {
      list: async () => [],
      revs: async () => {
        this.up();
        return Array.from(this.docs.values());
      },
      get: async <T,>(_k: string, id: string) => {
        this.up();
        const d = this.docs.get(id);
        if (!d) throw new ApiError(404, 'no such document');
        const copy = structuredClone(d) as Doc<T>;
        if (this.slow) await new Promise((ok) => setTimeout(ok, this.slow));
        return copy;
      },
      put: async <T,>(_k: string, id: string, rev: number, data: T) => {
        await this.held;
        this.up();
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
    store.useKeeper(new Resender(store));
    this.tabs.push(store);
    return new Books(store);
  }
  ids = (): string[] => ((this.docs.get('x')?.data as DrawingsDoc | undefined)?.items ?? []).map((i) => i.id).sort();
}

const d = (id: string, over: Partial<Drawing> = {}): Drawing => ({ id, tool: 'ray', pane: 'main', points: [{ t: 1, p: 1 }], style: {}, z: 0, createdAt: 0, ...over });
const add = (x: Drawing): Change => ({ doc: 'x', id: x.id, before: null, after: x });
const settle = (): Promise<void> => vi.advanceTimersByTimeAsync(3000).then(() => undefined);

/** What lies in the browser because the server does not have it */
const kept = (): string[] => Object.keys(localStorage);

describe('Books', () => {
  afterEach(() => localStorage.clear());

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

  const both = async (): Promise<{ server: Server; a: Books; b: Books; stack: UndoStack }> => {
    vi.useFakeTimers();
    const server = new Server();
    const [a, b] = [server.tab('a'), server.tab('b')];
    a.open('x');
    b.open('x');
    await settle();
    return { server, a, b, stack: new UndoStack() };
  };

  it('keeps what was drawn before the stored drawings came', async () => {
    vi.useFakeTimers();
    const server = new Server();
    server.docs.set('x', { id: 'x', rev: 3, updatedAt: 0, data: { v: 1, items: [d('old', { mod: 5 })] } });
    const a = server.tab('a');
    a.open('x');
    a.commit([add(d('new'))]);
    await settle();
    expect(server.ids()).toEqual(['new', 'old']);
    expect(Array.from(a.open('x').items.keys()).sort()).toEqual(['new', 'old']);
    vi.useRealTimers();
  });

  it('asks again for drawings that could not be read, and loses none that were made meanwhile', async () => {
    vi.useFakeTimers();
    const server = new Server();
    server.docs.set('x', { id: 'x', rev: 1, updatedAt: 0, data: { v: 1, items: [d('old', { mod: 5 })] } });
    const a = server.tab('a');
    const said: string[] = [];
    a.events.on('error', ({ reading }) => said.push(reading ? 'read' : 'write'));
    server.down = true;
    expect(await a.open('x').ready).toBe(false);
    a.commit([add(d('new'))]);
    await settle();
    expect(said).toEqual(['read', 'write']);
    server.down = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.ids()).toEqual(['new', 'old']);
    expect(a.open('x').items.has('old')).toBe(true);
    vi.useRealTimers();
  });

  it('undo takes back its own step, not what another device has done since', async () => {
    const { a, b, stack } = await both();
    a.commit([add(d('1'))]);
    await settle();
    const own = a.open('x').items.get('1') as Drawing;
    a.commit([{ doc: 'x', id: '1', before: own, after: { ...own, points: [{ t: 7, p: 7 }] } }], { stack, label: 'move' });
    await settle();
    const theirs = b.open('x').items.get('1') as Drawing;
    b.commit([{ doc: 'x', id: '1', before: theirs, after: { ...theirs, style: { color: 'red' }, locked: true } }]);
    await settle();
    stack.undo();
    await settle();
    for (const t of [a, b]) expect(t.open('x').items.get('1')).toMatchObject({ points: [{ t: 1, p: 1 }], style: { color: 'red' }, locked: true });
    stack.redo();
    b.commit([{ doc: 'x', id: '1', before: theirs, after: null }]);
    await settle();
    // Removed elsewhere: to undo a move does not bring it back.
    stack.undo();
    await settle();
    expect(a.open('x').items.size).toBe(0);
    vi.useRealTimers();
  });

  it('undo of a drag stays in the shares another device has turned the drawing to since', async () => {
    const x = { at: 1000, new: 4, old: 1 };
    const line = (p: number, more: Partial<Drawing> = {}): Drawing => d('1', { tool: 'hline', pane: 'main', points: [{ t: 1, p }], ...more });
    for (const [marks, turnedTo, undone, redone] of [
      [[{ ...x, on: 2000 }], 117.5, 120, 117.5],
      [[{ ...x, left: true }], 470, 480, 470],
    ] as const) {
      const { a, b, stack } = await both();
      a.commit([add(line(480))]);
      await settle();
      const own = a.open('x').items.get('1') as Drawing;
      a.commit([{ doc: 'x', id: '1', before: own, after: { ...own, points: [{ t: 1, p: 470 }] } }], { stack, label: 'move' });
      await settle();
      const theirs = b.open('x').items.get('1') as Drawing;
      b.commit([{ doc: 'x', id: '1', before: theirs, after: { ...theirs, points: [{ t: 1, p: turnedTo }], splits: marks } }]);
      await settle();
      stack.undo();
      await settle();
      for (const t of [a, b]) expect(t.open('x').items.get('1')).toMatchObject({ points: [{ t: 1, p: undone }], splits: marks });
      stack.redo();
      await settle();
      expect(b.open('x').items.get('1')).toMatchObject({ points: [{ t: 1, p: redone }], splits: marks });
      vi.useRealTimers();
    }
  });

  it('undo of several steps that became one goes back to the first', async () => {
    const { a, stack } = await both();
    a.commit([add(d('1', { style: { color: 'red' } })), add(d('2', { style: { color: 'blue' } }))]);
    for (const color of ['red', 'green']) {
      const now = Array.from(a.open('x').items.values());
      a.commit(now.map((x) => ({ doc: 'x', id: x.id, before: x, after: { ...x, style: { color } } })), { stack, label: 'colour', mergeKey: 'style' });
    }
    stack.undo();
    expect(Array.from(a.open('x').items.values(), (x) => x.style.color)).toEqual(['red', 'blue']);
    vi.useRealTimers();
  });

  it('a device that slept through a large removal does not bring anything back', async () => {
    const { server, a, b } = await both();
    const many = Array.from({ length: 900 }, (_, i) => d(`n${i}`));
    a.commit(many.map(add));
    await settle();
    const c = server.tab('c');
    c.open('x');
    await settle();
    expect(c.open('x').items.size).toBe(900);
    server.tabs.pop();
    a.commit(many.map((x) => ({ doc: 'x', id: x.id, before: x, after: null })));
    // Joining two versions shortens the list of what is gone.
    b.commit([add(d('b1'))]);
    await settle();
    c.commit([add(d('c1'))]);
    c.reload();
    await settle();
    expect(server.ids()).toEqual(['b1', 'c1']);
    expect(Array.from(c.open('x').items.keys()).sort()).toEqual(['b1', 'c1']);
    vi.useRealTimers();
  });

  it('drawn right after the connection is back, before what others drew has been read: nobody loses anything', async () => {
    const { server, a, b } = await both();
    // b has no connection, and hears nothing.
    const [desk, phone] = server.tabs;
    server.tabs = [desk];
    server.down = true;
    b.commit([add(d('b1'))]);
    await vi.advanceTimersByTimeAsync(800);
    server.down = false;
    a.commit([add(d('a1'))]);
    await vi.advanceTimersByTimeAsync(800);
    expect(server.ids()).toEqual(['a1']);
    server.tabs = [desk, phone];
    // Reading takes longer than the pause before a save.
    server.slow = 1500;
    phone.saved();
    await vi.advanceTimersByTimeAsync(20);
    expect(server.ids()).toEqual(['a1', 'b1']);
    b.commit([add(d('b2'))]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(server.ids()).toEqual(['a1', 'b1', 'b2']);
    for (const page of [a, b]) expect(Array.from(page.open('x').items.keys()).sort()).toEqual(['a1', 'b1', 'b2']);
    expect(kept()).toEqual([]);
    vi.useRealTimers();
  });

  it('what another page keeps while its older state is brought to the server stays for the next time', async () => {
    const { server } = await both();
    const doc = (...ids: string[]): string => JSON.stringify({ data: { items: ids.map((id) => d(id)) }, base: { items: [] }, at: Date.now() / 1000 });
    localStorage.setItem('chartwick.unsent.doc.gone/drawings/x', doc('1'));
    const go = server.hold();
    const done = recover(server.tabs[0], { drawings: recoverDrawings });
    await vi.advanceTimersByTimeAsync(10);
    localStorage.setItem('chartwick.unsent.doc.gone/drawings/x', doc('1', '2'));
    go();
    await vi.advanceTimersByTimeAsync(10);
    await done;
    expect([server.ids(), kept().length]).toEqual([['1'], 1]);
    await recover(server.tabs[0], { drawings: recoverDrawings });
    expect([server.ids(), kept()]).toEqual([['1', '2'], []]);
    vi.useRealTimers();
  });

  it('hands what is not stored to the next page', async () => {
    const { server, a } = await both();
    a.commit([add(d('1')), add(d('2'))]);
    await settle();
    expect(kept()).toEqual([]);
    server.down = true;
    const own = a.open('x').items.get('1') as Drawing;
    a.commit([add(d('3')), { doc: 'x', id: '1', before: own, after: null }]);
    await settle();
    const [key] = kept();
    const left = localStorage.getItem(key) as string;
    // The page is closed.
    server.tabs[0].reset();
    a.reset();
    server.down = false;
    const next = server.tab('c');
    next.open('x');
    await settle();
    await recover(server.tabs[2], { drawings: recoverDrawings });
    await settle();
    expect([server.ids(), kept()]).toEqual([['2', '3'], []]);
    expect(Array.from(next.open('x').items.keys()).sort()).toEqual(['2', '3']);
    // Once more, as when the first page had stored it after all: nothing is written.
    const { rev } = server.docs.get('x') as Doc<unknown>;
    localStorage.setItem(key, left);
    await recover(server.tabs[2], { drawings: recoverDrawings });
    expect([server.docs.get('x')?.rev, kept()]).toEqual([rev, []]);
    vi.useRealTimers();
  });

  it('what a closed page had left does not bring back what others have removed since, however much it was', async () => {
    const { server, a, b } = await both();
    const many = Array.from({ length: 900 }, (_, i) => d(`n${i}`));
    a.commit(many.map(add));
    await settle();
    server.down = true;
    b.commit([add(d('b1'))]);
    await settle();
    expect(kept()).toHaveLength(1);
    server.tabs[1].reset();
    b.reset();
    server.down = false;
    a.commit(many.map((x) => ({ doc: 'x', id: x.id, before: x, after: null })));
    const c = server.tab('c');
    c.open('x');
    c.commit([add(d('c1'))]);
    await settle();
    await recover(server.tabs[2], { drawings: recoverDrawings });
    await settle();
    expect([server.ids(), kept()]).toEqual([['b1', 'c1'], []]);
    vi.useRealTimers();
  });

  it('nor does what was drawn while the last write that arrived was on its way', async () => {
    const { server, a, b } = await both();
    const many = Array.from({ length: 900 }, (_, i) => d(`n${i}`));
    a.commit(many.map(add));
    await settle();
    const go = server.hold();
    b.commit([add(d('b1'))]);
    await vi.advanceTimersByTimeAsync(800);
    b.commit([add(d('b2'))]);
    go();
    while (!server.ids().includes('b1')) await Promise.resolve();
    server.down = true;
    await settle();
    expect(kept()).toHaveLength(1);
    server.tabs[1].reset();
    b.reset();
    server.down = false;
    a.commit(many.map((x) => ({ doc: 'x', id: x.id, before: x, after: null })));
    await settle();
    const c = server.tab('c');
    c.open('x');
    await settle();
    await recover(server.tabs[2], { drawings: recoverDrawings });
    await settle();
    expect([server.ids(), kept()]).toEqual([['b1', 'b2'], []]);
    vi.useRealTimers();
  });

  it('what is sent again after a break is what is on the chart by then, without what others have removed', async () => {
    const { server, a, b } = await both();
    const c = server.tab('c');
    c.open('x');
    const many = Array.from({ length: 900 }, (_, i) => d(`n${i}`));
    a.commit(many.map(add));
    await settle();
    // Nothing reaches one of them, neither answers nor news.
    const [one, asleep, other] = server.tabs;
    server.tabs = [one, other];
    server.down = true;
    b.commit([add(d('b1'))]);
    await vi.advanceTimersByTimeAsync(800);
    server.down = false;
    // Two at once: joining them shortens the list of what is gone.
    a.commit(many.map((x) => ({ doc: 'x', id: x.id, before: x, after: null })));
    c.commit([add(d('c1'))]);
    await vi.advanceTimersByTimeAsync(2000);
    server.tabs = [one, asleep, other];
    b.reload();
    await vi.advanceTimersByTimeAsync(20_000);
    expect([server.ids(), kept()]).toEqual([['b1', 'c1'], []]);
    expect(Array.from(b.open('x').items.keys()).sort()).toEqual(['b1', 'c1']);
    vi.useRealTimers();
  });

  it('copies the drawings of a layout, with their groups', async () => {
    vi.useFakeTimers();
    const server = new Server();
    const a = server.tab('a');
    a.open('l1~A');
    a.open('l2~A');
    await settle();
    server.docs.set('l1~B', { id: 'l1~B', rev: 1, updatedAt: 0, data: { v: 1, items: [d('b')] } });
    server.docs.set('l10~A', { id: 'l10~A', rev: 1, updatedAt: 0, data: { v: 1, items: [d('other')] } });
    const group = { id: 'g', name: 'G' };
    a.commit([
      { doc: 'l1~A', group: 'g', before: null, after: group },
      { doc: 'l1~A', id: '1', before: null, after: d('1', { group: 'g', cell: 'c2' }) },
    ]);
    const done = a.copyLayout('l1', 'l2');
    await settle();
    await done;
    const of = (id: string): DrawingsDoc => server.docs.get(id)?.data as DrawingsDoc;
    const [copy] = of('l2~A').items;
    expect(copy).toMatchObject({ cell: 'c2', points: [{ t: 1, p: 1 }] });
    expect(copy.id).not.toBe('1');
    expect(of('l2~A').groups).toEqual([expect.objectContaining({ name: 'G', id: copy.group })]);
    expect(a.get('l2~A')?.items.size).toBe(1);
    expect(of('l2~B').items).toHaveLength(1);
    expect(of('l1~A').items.map((x) => x.id)).toEqual(['1']);
    expect(Array.from(server.docs.keys()).sort()).toEqual(['l10~A', 'l1~A', 'l1~B', 'l2~A', 'l2~B']);
    vi.useRealTimers();
  });

  it('a symbol of the copy that is opened and drawn on before the copy is stored has both', async () => {
    vi.useFakeTimers();
    const server = new Server();
    const a = server.tab('a');
    a.open('l1~A');
    await settle();
    server.docs.set('l1~B', { id: 'l1~B', rev: 1, updatedAt: 0, data: { v: 1, items: [d('b')] } });
    a.commit([{ doc: 'l1~A', id: '1', before: null, after: d('1') }]);
    await settle();
    const go = server.hold();
    const done = a.copyLayout('l1', 'l2');
    await settle();
    const book = a.open('l2~B');
    await settle();
    expect(book.items.size).toBe(1);
    a.commit([{ doc: 'l2~B', id: 'new', before: null, after: d('new') }]);
    await settle();
    go();
    await settle();
    await done;
    expect((server.docs.get('l2~B')?.data as DrawingsDoc).items).toHaveLength(2);
    expect(book.items.size).toBe(2);
    vi.useRealTimers();
  });

  it('copies what was drawn on one chart alone to another one, on every symbol', async () => {
    vi.useFakeTimers();
    const server = new Server();
    const a = server.tab('a');
    a.open('l1~A');
    await settle();
    server.docs.set('l1~B', { id: 'l1~B', rev: 1, updatedAt: 0, data: { v: 1, items: [d('b', { cell: 'c1' })] } });
    server.docs.set('l10~A', { id: 'l10~A', rev: 1, updatedAt: 0, data: { v: 1, items: [d('far', { cell: 'c1' })] } });
    a.commit([
      { doc: 'l1~A', group: 'g', before: null, after: { id: 'g', name: 'G', parent: 'h' } },
      { doc: 'l1~A', group: 'h', before: null, after: { id: 'h', name: 'H' } },
      { doc: 'l1~A', group: 'x', before: null, after: { id: 'x', name: 'X' } },
      { doc: 'l1~A', id: '1', before: null, after: d('1', { group: 'g', cell: 'c1' }) },
      { doc: 'l1~A', id: '2', before: null, after: d('2', { cell: 'c1', sync: 'layout' }) },
      { doc: 'l1~A', id: '3', before: null, after: d('3', { cell: 'c2' }) },
    ]);
    const done = a.copyCell('l1', 'c1', 'c3');
    await settle();
    await done;
    await settle();
    const of = (id: string): DrawingsDoc => server.docs.get(id)?.data as DrawingsDoc;
    const copies = of('l1~A').items.filter((x) => x.cell === 'c3');
    expect(copies).toHaveLength(1);
    const groups = of('l1~A').groups ?? [];
    const mine = groups.find((g) => g.id === copies[0].group);
    expect(mine).toMatchObject({ name: 'G' });
    expect(groups.find((g) => g.id === mine?.parent)).toMatchObject({ name: 'H' });
    expect(groups.filter((g) => g.name === 'X')).toHaveLength(1);
    expect(of('l1~A').items).toHaveLength(4);
    expect(of('l1~B').items.map((x) => x.cell).sort()).toEqual(['c1', 'c3']);
    expect(of('l10~A').items).toHaveLength(1);
    vi.useRealTimers();
  });
});
