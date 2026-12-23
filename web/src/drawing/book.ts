import { docs as defaultDocs, type DocStore } from '../core/docs';
import { deepEqual } from '../core/equal';
import { Emitter, type Unsub } from '../core/events';
import type { UndoStack } from '../core/undo';
import { mergeDocs, normalizeDoc, storedDoc, type Drawing, type DrawingGroup, type DrawingsDoc } from './model';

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

/** One stored document: the drawings of a symbol in a layout, or its globally synced ones. */
export class Book {
  readonly items = new Map<string, Drawing>();
  readonly groups = new Map<string, DrawingGroup>();
  gone: Record<string, number> = {};
  /** Entries that are no drawings; they stay stored until the user removes them */
  unread: readonly unknown[] = [];
  /** Those that were removed, for the ones without an id */
  private readonly unwanted: unknown[] = [];
  loaded = false;
  /** Drawings shown in a passing state (being dragged) → what they really are; null for new ones */
  readonly held = new Map<string, Drawing | null>();
  ready: Promise<void> = Promise.resolve();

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

  /** What the server has, without what was removed here. */
  read(raw: unknown): DrawingsDoc {
    const { unread, ...d } = normalizeDoc(raw);
    const left = unread?.filter((x) => !this.unwanted.some((y) => deepEqual(x, y))) ?? [];
    return left.length > 0 ? { ...d, unread: left } : d;
  }
}

/**
 * The documents in use, shared by all charts of the page. Every change goes through
 * `commit`, which stamps it, stores it and records how to undo it.
 */
export class Books {
  readonly events = new Emitter<{ changed: { doc: string }; error: { error: unknown } }>();
  private readonly map = new Map<string, Book>();
  private off: Unsub | null = null;
  private last = 0;
  /** Documents the server has; most symbols have none, and asking for those would be an error */
  private index: Promise<Set<string>> | null = null;
  private retry = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly docs: Pick<DocStore, 'get' | 'ids' | 'put' | 'onChange' | 'isDirty'> = defaultDocs,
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
    book.ready = this.pull(id).finally(() => {
      book.loaded = true;
      this.events.emit('changed', { doc: id });
    });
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
    for (const timer of this.retry.values()) clearTimeout(timer);
    this.retry.clear();
  }

  /** Reads the server's version and joins it with this tab's. */
  private async pull(id: string): Promise<void> {
    const book = this.map.get(id);
    if (!book) return;
    try {
      this.index ??= this.docs.ids(KIND).then((ids) => new Set(ids));
      if (!(await this.index).has(id)) return;
      const d = await this.docs.get<unknown>(KIND, id);
      if (!d || this.map.get(id) !== book) return;
      this.adopt(book, book.read(d.data));
      // A write that waits holds older data than this and would now pass the revision check.
      if (this.docs.isDirty(KIND, id)) this.save(book);
    } catch (error) {
      this.index = null;
      this.events.emit('error', { error });
    }
  }

  private adopt(book: Book, theirs: DrawingsDoc): void {
    const merged = mergeDocs(theirs, book.data());
    const shown = Array.from(book.held.keys(), (id) => book.items.get(id));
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
      undo: () => this.apply(reversed(changes)),
      redo: () => this.apply(changes),
    });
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
    const timer = this.retry.get(book.id);
    if (timer) clearTimeout(timer);
    this.retry.delete(book.id);
    const data = storedDoc(book.data());
    this.docs
      .put<DrawingsDoc>(KIND, book.id, data, {
        debounceMs: SAVE_MS,
        merge: (server, mine) => storedDoc(mergeDocs(book.read(server), book.read(mine))),
      })
      .then(
        (d) => {
          void this.index?.then((ids) => ids.add(book.id));
          // Another tab had stored something meanwhile: take its part over.
          if (d.data !== data && this.map.get(book.id) === book) this.adopt(book, book.read(d.data));
        },
        (error: unknown) => {
          if (this.map.get(book.id) !== book || this.retry.has(book.id)) return;
          this.events.emit('error', { error });
          this.retry.set(book.id, setTimeout(() => this.save(book), RETRY_MS));
        },
      );
  }
}

export const books = new Books();
