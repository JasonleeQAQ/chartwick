import { docs as defaultDocs, type DocStore } from '../core/docs';
import { deepEqual } from '../core/equal';
import { Emitter, type Unsub } from '../core/events';
import type { UndoStack } from '../core/undo';
import { inSharesOf } from './split-model';
import { docId, joinDocs, mergeDocs, newId, normalizeDoc, storedDoc, type Drawing, type DrawingGroup, type DrawingsDoc } from './model';

const KIND = 'drawings';
const SAVE_MS = 700;
const RETRY_MS = 8000;

export interface Change {
  /** Document the drawing is in */
  doc: string;
  id: string;
  before: Drawing | null;
  after: Drawing | null;
}

export interface GroupChange {
  doc: string;
  group: string;
  before: DrawingGroup | null;
  after: DrawingGroup | null;
}

export type AnyChange = Change | GroupChange;
const isGroup = (c: AnyChange): c is GroupChange => 'group' in c;
const reversed = (list: readonly AnyChange[]): AnyChange[] =>
  list.map((c): AnyChange => (isGroup(c) ? { ...c, before: c.after, after: c.before } : { ...c, before: c.after, after: c.before })).reverse();

/** `now` with what differs between `from` and `to`; what somebody else has changed besides stays. */
function carried<T extends object>(now: T, from: T, to: T): T {
  const out = { ...now } as Record<string, unknown>;
  const [a, b] = [from, to] as Array<Record<string, unknown>>;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === 'mod' || deepEqual(a[k], b[k])) continue;
    if (k === 'style' && out.style) out.style = carried(out.style, a.style as object, b.style as object);
    else if (b[k] === undefined) delete out[k];
    else out[k] = b[k];
  }
  return out as T;
}

/** One stored document: the drawings of a symbol in a layout, or its globally synced ones. */
export class Book {
  readonly items = new Map<string, Drawing>();
  readonly groups = new Map<string, DrawingGroup>();
  gone: Record<string, number> = {};
  /** Entries that are no drawings; they stay stored until the user removes them */
  unread: readonly unknown[] = [];
  /** Those that were removed, for the ones without an id */
  private readonly unwanted: unknown[] = [];
  /** The newest version of the server this page has read or written, and what was in it: id → revision */
  rev = 0;
  private there = new Map<string, number>();
  /** Drawings shown in a passing state (being dragged) → what they really are; null for new ones */
  readonly held = new Map<string, Drawing | null>();
  /** Read from the server; false when that failed and is tried again */
  ready: Promise<boolean> = Promise.resolve(true);
  /** Drawings that somebody else has changed while this page showed them */
  readonly foreign = new Set<string>();

  constructor(readonly id: string) {}

  /** What is to be stored: drawings that are being dragged as they were before. */
  data(): DrawingsDoc {
    const items = Array.from(this.items.values(), (d) => (this.held.has(d.id) ? this.held.get(d.id) : d)).filter((d) => !!d);
    return { v: 1, items, groups: Array.from(this.groups.values()), gone: this.gone, ...(this.unread.length > 0 && { unread: this.unread.slice() }) };
  }

  removeUnread(list: readonly unknown[], mod: number): void {
    this.unwanted.push(...list);
    for (const x of list) {
      const { id } = (x ?? {}) as { id?: unknown };
      if (typeof id === 'string' && !this.items.has(id)) this.gone[id] = mod;
    }
    this.unread = this.unread.filter((x) => !list.includes(x));
  }

  /** What the server had when this page last heard of it: with it a later page can tell what is of this one. */
  base = (): Record<string, number> => Object.fromEntries(this.there);

  /** Remembers a version of the server, unless a newer one is known already. */
  seen(rev: number, d: DrawingsDoc): void {
    if (rev < this.rev) return;
    this.rev = rev;
    this.there = new Map([...d.items, ...(d.groups ?? [])].map((x) => [x.id, x.mod ?? 0]));
  }

  join(theirs: DrawingsDoc, mine: DrawingsDoc = this.data()): DrawingsDoc {
    return joinDocs(theirs, mine, this.there);
  }

  /** What the server has, without what was removed here. */
  read(raw: unknown): DrawingsDoc {
    const { unread, ...d } = normalizeDoc(raw);
    const left = unread?.filter((x) => !this.unwanted.some((y) => deepEqual(x, y))) ?? [];
    return left.length > 0 ? { ...d, unread: left } : d;
  }
}

/** Copies under names of their own, in groups of their own. */
function named(items: readonly Drawing[], groups: readonly DrawingGroup[]): { copies: Drawing[]; theirs: DrawingGroup[] } {
  const names = new Map(groups.map((g) => [g.id, newId('g')]));
  const of = (g: string | undefined): string | undefined => (g === undefined ? undefined : names.get(g));
  return { copies: items.map((d) => ({ ...d, id: newId(), group: of(d.group) })), theirs: groups.map((g) => ({ ...g, id: names.get(g.id) as string, parent: of(g.parent) })) };
}

/**
 * The documents in use, shared by all charts of the page. Every change goes through
 * `commit`, which stamps it, stores it and records how to undo it.
 */
export class Books {
  readonly events = new Emitter<{ changed: { doc: string }; /** The server has answered */ well: { doc: string }; error: { error: unknown; reading?: boolean } }>();
  private readonly map = new Map<string, Book>();
  private off: Unsub | null = null;
  private last = 0;
  /** Documents the server has; most symbols have none, and asking for those would be an error */
  private index: Promise<Set<string>> | null = null;
  /** Those that could not be read, to be asked for again */
  private unanswered = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly docs: Pick<DocStore, 'get' | 'ids' | 'put' | 'onChange' | 'waits'> = defaultDocs,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** The book, loading it when it is asked for the first time. */
  open(id: string): Book {
    const known = this.map.get(id);
    if (known) return known;
    this.off ??= this.docs.onChange(KIND, (doc, rev, remote) => {
      if (!remote || rev === 0) return;
      void this.index?.then((ids) => ids.add(doc));
      if (this.map.has(doc)) void this.pull(doc);
    });
    const book = new Book(id);
    this.map.set(id, book);
    book.ready = this.pull(id).finally(() => this.events.emit('changed', { doc: id }));
    return book;
  }

  get = (id: string): Book | undefined => this.map.get(id);

  /** The connection was gone: changes of others may have been missed. */
  reload(): void {
    this.index = null;
    for (const id of this.map.keys()) void this.pull(id);
  }

  /** Forgets everything (log-out). */
  reset(): void {
    this.index = null;
    this.off?.();
    this.off = null;
    this.map.clear();
    this.unanswered.forEach((timer) => clearTimeout(timer));
    this.unanswered.clear();
  }

  /** Reads the server's version and joins it with this tab's. */
  private async pull(id: string): Promise<boolean> {
    const book = this.map.get(id);
    if (!book) return false;
    clearTimeout(this.unanswered.get(id));
    this.unanswered.delete(id);
    try {
      this.index ??= this.docs.ids(KIND).then((ids) => new Set(ids));
      const d = (await this.index).has(id) ? await this.docs.get<unknown>(KIND, id) : null;
      if (this.map.get(id) !== book) return false;
      if (d) this.adopt(book, book.read(d.data), d.rev);
      // A write that waits, or is to be sent again, holds older data than this and would now pass the revision check.
      if (d && this.docs.waits(KIND, id)) this.save(book);
      this.events.emit('well', { doc: id });
      return true;
    } catch (error) {
      this.index = null;
      if (this.map.get(id) !== book) return false;
      this.events.emit('error', { error, reading: true });
      if (!this.unanswered.has(id)) this.unanswered.set(id, setTimeout(() => void this.pull(id), RETRY_MS));
      return false;
    }
  }

  private adopt(book: Book, theirs: DrawingsDoc, rev: number): void {
    // An answer that a newer version has overtaken says nothing about what was removed.
    const merged = rev < book.rev ? mergeDocs(theirs, book.data()) : book.join(theirs);
    book.seen(rev, theirs);
    const shown = Array.from(book.held.keys(), (id) => book.items.get(id));
    for (const d of merged.items) if (book.items.has(d.id) && book.items.get(d.id)?.mod !== d.mod) book.foreign.add(d.id);
    book.items.clear();
    for (const d of merged.items) book.items.set(d.id, d);
    for (const d of shown) {
      if (!d) continue;
      // The drag goes on; what it goes back to is the newest stored version.
      if (book.held.get(d.id)) book.held.set(d.id, book.items.get(d.id) ?? null);
      book.items.set(d.id, d);
    }
    book.groups.clear();
    for (const g of merged.groups ?? []) book.groups.set(g.id, g);
    book.gone = merged.gone ?? {};
    book.unread = merged.unread ?? [];
    for (const d of merged.items) this.last = Math.max(this.last, d.mod ?? 0);
    this.events.emit('changed', { doc: book.id });
  }

  /** Later than every revision seen so far, also when another machine's clock is ahead. */
  private stamp(): number {
    this.last = Math.max(this.now(), this.last + 1);
    return this.last;
  }

  /** Shows drawings in a passing state: not stored, not undoable. `commit` or `drop` ends it. */
  preview(doc: string, list: readonly Drawing[]): void {
    const book = this.open(doc);
    for (const d of list) {
      if (!book.held.has(d.id)) book.held.set(d.id, book.items.get(d.id) ?? null);
      book.items.set(d.id, d);
    }
    this.events.emit('changed', { doc });
  }

  /** Ends a preview: everything is again what it was. */
  drop(doc: string): void {
    const book = this.open(doc);
    if (book.held.size === 0) return;
    for (const [id, before] of book.held) {
      if (before) book.items.set(id, before);
      else book.items.delete(id);
    }
    book.held.clear();
    this.events.emit('changed', { doc });
  }

  /** Carries changes out and stores them; with a stack they become one undoable step. */
  commit(changes: readonly AnyChange[], undo?: { stack: UndoStack; label: string; mergeKey?: string }): void {
    if (changes.length === 0) return;
    this.apply(changes);
    undo?.stack.push({
      label: undo.label,
      mergeKey: undo.mergeKey,
      undo: () => this.apply(this.asItIs(reversed(changes))),
      redo: () => this.apply(this.asItIs(changes)),
    });
  }

  /** A step back or forth. Where another device had its hands on a drawing too, only what the step had changed is touched, and what is gone stays gone. */
  private asItIs = (changes: readonly AnyChange[]): AnyChange[] =>
    changes.flatMap((c): AnyChange[] => {
      const book = this.open(c.doc);
      if (isGroup(c) || !c.before || !c.after) return [c];
      const now = book.items.get(c.id);
      if (!now) return [];
      if (!book.foreign.has(c.id)) return [c];
      // A step that turned it itself brings its marks along.
      const [before, after] = deepEqual(c.before.splits, c.after.splits) ? [inSharesOf(c.before, now), inSharesOf(c.after, now)] : [c.before, c.after];
      return [{ ...c, after: carried(now, before, after) }];
    });

  /** Puts the drawings of one layout, or those on one symbol of it, into another, under names of their own. */
  async copyLayout(from: string, to: string, symbol?: string): Promise<void> {
    const start = docId(from, '');
    const only = symbol && docId(from, symbol);
    const ids = new Set([...(await this.docs.ids(KIND)), ...this.map.keys()]);
    for (const id of ids) {
      if (only ? id !== only : !id.startsWith(start)) continue;
      const book = this.map.get(id);
      if (book && !(await book.ready) && !(await this.pull(id))) throw new Error('drawings could not be read');
      const { items, groups = [] } = book?.data() ?? normalizeDoc((await this.docs.get<unknown>(KIND, id))?.data);
      const doc = docId(to, '') + id.slice(start.length);
      const { copies, theirs } = named(items, groups);
      // Never past the book: who opens the symbol before all is stored has the copies too, and what is drawn on it then joins them.
      if (copies.length > 0) this.commit([...theirs.map((g): GroupChange => ({ doc, group: g.id, before: null, after: g })), ...copies.map((d): Change => ({ doc, id: d.id, before: null, after: d }))]);
    }
  }

  /** What was drawn on one chart of a layout alone, on another of its charts too, whatever symbol it is on. */
  async copyCell(layout: string, from: string, to: string): Promise<void> {
    const start = docId(layout, '');
    const stored = await this.docs.ids(KIND);
    const index = await this.index;
    stored.forEach((id) => index?.add(id));
    for (const doc of new Set([...stored, ...this.map.keys()])) {
      if (!doc.startsWith(start)) continue;
      const book = this.open(doc);
      if (!(await book.ready) && !(await this.pull(doc))) throw new Error('drawings could not be read');
      const { items, groups = [] } = book.data();
      const own = items.filter((d) => d.cell === from && d.sync !== 'layout' && d.sync !== 'global');
      if (own.length === 0) continue;
      // With the groups around their groups
      const used = new Set(own.map((d) => d.group));
      for (let n = 0; n !== used.size; ) {
        n = used.size;
        for (const g of groups) if (used.has(g.id)) used.add(g.parent);
      }
      const { copies, theirs } = named(own, groups.filter((g) => used.has(g.id)));
      this.commit([...theirs.map((g): GroupChange => ({ doc, group: g.id, before: null, after: g })), ...copies.map((d): Change => ({ doc, id: d.id, before: null, after: { ...d, cell: to } }))]);
    }
  }

  private apply(changes: readonly AnyChange[]): void {
    const touched = new Set<Book>();
    const mod = this.stamp();
    for (const c of changes) {
      const book = this.open(c.doc);
      touched.add(book);
      const id = isGroup(c) ? c.group : c.id;
      if (!c.after) {
        (isGroup(c) ? book.groups : book.items).delete(id);
        book.gone[id] = mod;
      } else {
        delete book.gone[id];
        if (isGroup(c)) book.groups.set(id, { ...(c.after as DrawingGroup), mod });
        else book.items.set(id, { ...(c.after as Drawing), mod });
      }
      book.held.delete(id);
    }
    for (const book of touched) {
      this.save(book);
      this.events.emit('changed', { doc: book.id });
    }
  }

  /** The user does not want entries that are no drawings any more. */
  removeUnread(doc: string, list: readonly unknown[]): void {
    const book = this.open(doc);
    book.removeUnread(list, this.stamp());
    this.save(book);
    this.events.emit('changed', { doc });
  }

  private save(book: Book): void {
    const data = storedDoc(book.data());
    this.docs
      .put<DrawingsDoc>(KIND, book.id, data, {
        debounceMs: SAVE_MS,
        base: book.base(),
        merge: (server, mine) => storedDoc(book.join(book.read(server), book.read(mine))),
      })
      .then(
        (d) => {
          void this.index?.then((ids) => ids.add(book.id));
          if (this.map.get(book.id) !== book) return;
          // Another tab had stored something meanwhile: take its part over.
          if (d.data !== data) this.adopt(book, book.read(d.data), d.rev);
          else book.seen(d.rev, book.read(data));
          this.events.emit('well', { doc: book.id });
        },
        (error: unknown) => {
          // core/docs-later.ts sends it again.
          if (this.map.get(book.id) === book) this.events.emit('error', { error });
        },
      );
  }
}

export const books = new Books();
