import { ApiError, CLIENT_ID, deleteDoc, getDoc, listDocRevs, listDocs, putDoc } from '../net/api-first';
import type { Doc, DocKind, WSDocChangedMsg } from '../net/types';
import { Emitter, type Unsub } from './events';

export type { Doc, DocKind };

export interface DocsApi {
  list<T>(kind: DocKind): Promise<Doc<T>[]>;
  revs?(kind: DocKind): Promise<Array<{ id: string; rev: number }>>;
  get<T>(kind: DocKind, id: string): Promise<Doc<T>>;
  put<T>(kind: DocKind, id: string, rev: number, data: T): Promise<Doc<T>>;
  del(kind: DocKind, id: string): Promise<unknown>;
}

const serverApi: DocsApi = { list: listDocs, revs: listDocRevs, get: getDoc, put: putDoc, del: deleteDoc };

/** Decides what to store when another tab saved first. `base`: what the server had when the changes in `mine` began. */
export type MergeFn<T> = (server: T, mine: T, base?: T) => T;

export interface PutOptions<T> {
  debounceMs?: number;
  merge?: MergeFn<T>;
  /** What the server had when the changes began, for `merge` and for the one by a later page (`Recover`) */
  base?: unknown;
}

type AnyMerge = (server: unknown, mine: unknown, base?: unknown) => unknown;

interface Pending {
  kind: DocKind;
  id: string;
  data: unknown;
  merge?: AnyMerge;
  base?: unknown;
  timer: ReturnType<typeof setTimeout> | null;
  sending: boolean;
  waiters: Array<{ resolve(d: Doc<never>): void; reject(e: unknown): void }>;
}

/** A write that the server did not take, and why */
export type Failed = Pick<Pending, 'kind' | 'id' | 'data' | 'merge' | 'base'> & { error: unknown };

/** Sends again what failed, and has it lie in the browser meanwhile: `Resender` in docs-later.ts. */
export interface Keeper {
  /** The page may be closed before the server has it, or has answered. It was made on this revision; missing when that is refused for certain. */
  keep(d: Omit<Failed, 'error'>, rev?: number): void;
  failed(key: string, f: Failed): void;
  /** The server has it, or nobody wants it any more. */
  settled(key: string, d: Pick<Failed, 'kind' | 'id'>): void;
  resend(all?: boolean): void;
  stop(): void;
}

/** `mine`: what this page had given to `put`, now that the server has it, merged or not */
type Change = { id: string; rev: number; remote: boolean; deleted: boolean; mine?: unknown };

/** These are stored by themselves: nobody waits in front of a dialog to see that it did not work. */
const byItself = (kind: DocKind): boolean => kind === 'layout' || kind === 'drawings';

/**
 * Typed client of the server document store. Writes to one document are coalesced
 * and never overlap. When the server has a newer revision (409) the two versions are
 * merged — by default ours wins — and sent once more.
 */
export class DocStore {
  /** By kind/id, as far as this page has heard; docs-later.ts compares them after a break. */
  readonly revs = new Map<string, number>();
  /** The revision before one that was merged on its way, see `merged`. */
  private unshown = new Map<string, number>();
  private pending = new Map<string, Pending>();
  /** Layouts and drawings whose last write the server did not take. What else fails is said where it was entered, and still on screen there. */
  readonly failed = new Map<string, Failed>();
  /** Loaded after the first picture */
  private keeper: Keeper | null = null;
  /** Kinds of which this page has read all: only of these it can say what it missed. */
  readonly read = new Set<DocKind>();
  /** Everything that failed since `saved` began to wait: its window goes too. */
  private missed = new Set<string>();
  private events = new Emitter<Record<string, Change>>();

  constructor(
    readonly api: DocsApi = serverApi,
    readonly clientId = CLIENT_ID,
  ) {}

  useKeeper(keeper: Keeper): void {
    this.keeper = keeper;
    this.failed.forEach((f, key) => keeper.failed(key, f));
  }

  async list<T>(kind: DocKind): Promise<Doc<T>[]> {
    const docs = await this.api.list<T>(kind);
    for (const d of docs) this.seen(kind, d);
    this.read.add(kind);
    return docs;
  }

  /** Which documents exist. Asking for one that does not is an error in the browser's console. */
  async ids(kind: DocKind): Promise<string[]> {
    return (await (this.api.revs ?? this.api.list)(kind)).map((d) => d.id);
  }

  /** Whether something of it is not on the server yet, also when that has failed. */
  waits(kind: DocKind, id: string): boolean {
    const key = `${kind}/${id}`;
    return this.pending.has(key) || this.failed.has(key);
  }

  /** Others have changed it, or deleted it when `rev` is 0. */
  tell(kind: DocKind, id: string, rev: number): void {
    this.events.emit(kind, { id, rev, remote: true, deleted: rev === 0 });
  }

  async get<T>(kind: DocKind, id: string): Promise<Doc<T> | null> {
    const doc = await this.peek<T>(kind, id);
    if (doc) this.seen(kind, doc);
    return doc;
  }

  /** Read, but not taken over yet: until `seen` a write is refused as made on an older one, so that it gets merged. */
  async peek<T>(kind: DocKind, id: string): Promise<Doc<T> | null> {
    try {
      return await this.api.get<T>(kind, id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  }

  /** What waits to be sent does not know of this revision: it must run into the 409, so that it gets merged. */
  seen(kind: DocKind, d: Doc<unknown>): void {
    const key = `${kind}/${d.id}`;
    if (this.failed.has(key) || (kind === 'layout' && this.pending.has(key))) return;
    this.revs.set(key, d.rev);
  }

  /**
   * It was merged with what others had stored, as `rev`, and is not on screen yet. What is changed there before does not
   * know of it: made on the revision before, it runs into the 409 and is merged as well.
   */
  merged(kind: DocKind, id: string, rev: number): void {
    const key = `${kind}/${id}`;
    this.revs.set(key, rev - 1);
    this.unshown.set(key, rev - 1);
  }

  /** What failed goes on from what the server has now, as whoever shows it does from here on. */
  rebase(kind: DocKind, id: string, server: unknown): void {
    const f = this.failed.get(`${kind}/${id}`);
    if (!f?.merge || f.base === undefined) return;
    Object.assign(f, { data: f.merge(server, f.data, f.base), base: server });
    this.keeper?.keep(f);
  }

  put<T>(kind: DocKind, id: string, data: T, opts: PutOptions<T> = {}): Promise<Doc<T>> {
    const key = `${kind}/${id}`;
    let p = this.pending.get(key);
    if (!p) {
      p = { kind, id, data, timer: null, sending: false, waiters: [] };
      this.pending.set(key, p);
    }
    p.data = data;
    if (opts.merge) p.merge = opts.merge as unknown as AnyMerge;
    if (opts.base !== undefined) p.base = opts.base;
    const cur = p;
    const result = new Promise<Doc<T>>((resolve, reject) => {
      cur.waiters.push({ resolve: resolve as (d: Doc<never>) => void, reject });
    });
    if (!cur.sending) this.arm(key, cur, opts.debounceMs ?? 0);
    return result;
  }

  /** True while a local change has not reached the server. */
  isDirty(kind: DocKind, id: string): boolean {
    return this.pending.has(`${kind}/${id}`);
  }

  /** What failed is not sent again: whoever shows it has said so, and still has it. */
  giveUp(kind: DocKind, id: string): void {
    const key = `${kind}/${id}`;
    if (!this.pending.has(key)) this.settled(key, { kind, id });
  }

  async del(kind: DocKind, id: string): Promise<void> {
    const key = `${kind}/${id}`;
    const p = this.pending.get(key);
    if (p?.timer) clearTimeout(p.timer);
    this.pending.delete(key);
    this.settled(key, { kind, id });
    this.missed.delete(key);
    p?.waiters.forEach((w) => w.reject(new Error('document deleted')));
    try {
      await this.api.del(kind, id);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    }
    this.revs.delete(key);
    this.events.emit(kind, { id, rev: 0, remote: false, deleted: true });
  }

  /** `remote`: another tab made the change. A deleted document has rev 0. */
  onChange(kind: DocKind, fn: (id: string, rev: number, remote: boolean, mine?: unknown) => void): Unsub {
    return this.events.on(kind, (c) => fn(c.id, c.deleted ? 0 : c.rev, c.remote, c.mine));
  }

  /** Feed for the WebSocket's doc_changed messages. */
  receive(msg: WSDocChangedMsg): void {
    if (msg.clientId === this.clientId) return;
    const key = `${msg.kind}/${msg.id}`;
    // Our own revision is kept: a waiting local write must run into the 409 so that it gets merged.
    if (msg.deleted) this.revs.delete(key);
    this.events.emit(msg.kind, {
      id: msg.id,
      rev: msg.rev,
      remote: true,
      deleted: Boolean(msg.deleted),
    });
  }

  /** Sends all waiting writes now. The page may be closed before the server answers. */
  flush(): Promise<unknown> {
    const jobs: Promise<unknown>[] = [];
    for (const [key, p] of this.pending) {
      if (!p.sending) {
        if (p.timer) clearTimeout(p.timer);
        p.timer = null;
        jobs.push(this.send(key, p));
      }
      // Kept after it was sent: only then can it be said whether it arrives.
      const rev = this.revs.get(key) ?? 0;
      if (byItself(p.kind)) this.keeper?.keep(p, this.unshown.get(key) === rev ? undefined : rev);
    }
    return Promise.all(jobs);
  }

  /**
   * Sends everything, also what is changed while it is being sent and what failed before, and waits for it at most this
   * long. False when something has not reached the server.
   */
  async saved(most = 3000): Promise<boolean> {
    let late = false;
    const timer = setTimeout(() => (late = true), most);
    this.missed.clear();
    this.keeper?.resend(true);
    while (this.pending.size > 0 && !late) {
      void this.flush();
      await new Promise((r) => setTimeout(r, 25));
    }
    clearTimeout(timer);
    return this.pending.size === 0 && this.failed.size === 0 && this.missed.size === 0;
  }

  /** Forgets everything; `saved` comes first where nothing is to be lost. What is kept in the browser stays there. */
  reset(): void {
    this.keeper?.stop();
    this.read.clear();
    this.failed.clear();
    for (const p of this.pending.values()) if (p.timer) clearTimeout(p.timer);
    this.pending.clear();
    this.revs.clear();
    this.unshown.clear();
    this.events.clear();
  }

  private arm(key: string, p: Pending, ms: number): void {
    if (p.timer) clearTimeout(p.timer);
    p.timer = setTimeout(() => {
      p.timer = null;
      void this.send(key, p);
    }, ms);
  }

  private async send(key: string, p: Pending): Promise<void> {
    p.sending = true;
    const { data, merge, base, waiters } = p;
    p.waiters = [];
    let doc: Doc<unknown> | null = null;
    let error: unknown;
    try {
      doc = await this.write(key, p.kind, p.id, data, merge, base);
      this.revs.set(key, doc.rev);
    } catch (err) {
      error = err;
    }
    p.sending = false;
    if (this.pending.get(key) === p) {
      if (doc) {
        // What was written meanwhile may be kept already, for the case that the page is closed.
        if (p.waiters.length === 0) this.settled(key, p);
        this.missed.delete(key);
      } else {
        this.missed.add(key);
        if (byItself(p.kind)) {
          const f = { kind: p.kind, id: p.id, data, merge, base, error };
          this.failed.set(key, f);
          this.keeper?.failed(key, f);
        }
      }
      // Written to again while this one was under way; that does not know yet what this one was merged with.
      if (p.waiters.length > 0) {
        if (doc && p.kind === 'layout') {
          // It goes on from this one. The `base` of drawings is no document, and they are merged without it.
          p.base = data;
          if (doc.data !== data) this.merged(p.kind, p.id, doc.rev);
        } else if (doc && doc.data !== data && p.merge && byItself(p.kind)) p.data = p.merge(doc.data, p.data);
        this.arm(key, p, 0);
      } else this.pending.delete(key);
    }
    if (doc) {
      this.events.emit(p.kind, { id: p.id, rev: doc.rev, remote: false, deleted: false, mine: data });
      waiters.forEach((w) => w.resolve(doc as Doc<never>));
    } else {
      waiters.forEach((w) => w.reject(error));
    }
  }

  /** The server has it, or nobody wants it any more. */
  private settled(key: string, d: Pick<Pending, 'kind' | 'id'>): void {
    this.failed.delete(key);
    if (byItself(d.kind)) this.keeper?.settled(key, d);
  }

  private async write(
    key: string,
    kind: DocKind,
    id: string,
    data: unknown,
    merge: AnyMerge | undefined,
    base: unknown,
  ): Promise<Doc<unknown>> {
    try {
      return { ...(await this.api.put(kind, id, this.revs.get(key) ?? 0, data)), data };
    } catch (err) {
      const theirs = conflictDoc(err);
      if (!theirs) throw err;
      const merged = theirs.data !== null && merge ? merge(theirs.data, data, base) : data;
      return { ...(await this.api.put(kind, id, theirs.rev, merged)), data: merged };
    }
  }
}

/** 409 body: `{doc}`; doc is null when the document was deleted meanwhile. */
function conflictDoc(err: unknown): { rev: number; data: unknown } | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const doc = (err.body as { doc?: Doc<unknown> | null } | undefined)?.doc;
  return doc ? { rev: doc.rev, data: doc.data } : { rev: 0, data: null };
}

export const docs = new DocStore();
