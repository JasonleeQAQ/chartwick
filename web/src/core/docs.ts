import { ApiError, CLIENT_ID, deleteDoc, getDoc, listDocIds, listDocs, putDoc } from '../net/api-first';
import type { Doc, DocKind, WSDocChangedMsg } from '../net/types';
import { Emitter, type Unsub } from './events';

export type { Doc, DocKind };

export interface DocsApi {
  list<T>(kind: DocKind): Promise<Doc<T>[]>;
  ids?(kind: DocKind): Promise<string[]>;
  get<T>(kind: DocKind, id: string): Promise<Doc<T>>;
  put<T>(kind: DocKind, id: string, rev: number, data: T): Promise<Doc<T>>;
  del(kind: DocKind, id: string): Promise<unknown>;
}

const serverApi: DocsApi = { list: listDocs, ids: listDocIds, get: getDoc, put: putDoc, del: deleteDoc };

/** Decides what to store when another tab saved first. */
export type MergeFn<T> = (server: T, mine: T) => T;

export interface PutOptions<T> {
  debounceMs?: number;
  merge?: MergeFn<T>;
}

type AnyMerge = (server: unknown, mine: unknown) => unknown;

interface Pending {
  kind: DocKind;
  id: string;
  data: unknown;
  merge?: AnyMerge;
  timer: ReturnType<typeof setTimeout> | null;
  sending: boolean;
  waiters: Array<{ resolve(d: Doc<never>): void; reject(e: unknown): void }>;
}

type Change = { id: string; rev: number; remote: boolean; deleted: boolean };

/**
 * Typed client of the server document store. Writes to one document are coalesced
 * and never overlap. When the server has a newer revision (409) the two versions are
 * merged — by default ours wins — and sent once more.
 */
export class DocStore {
  private revs = new Map<string, number>();
  private pending = new Map<string, Pending>();
  /** Layouts and drawings whose last write the server did not take. What else fails is said where it was entered, and still on screen there. */
  private failed = new Map<string, Pick<Pending, 'kind' | 'id' | 'data' | 'merge'>>();
  /** Everything that failed since `saved` began to wait: its window goes too. */
  private missed = new Set<string>();
  private events = new Emitter<Record<string, Change>>();

  constructor(
    private readonly api: DocsApi = serverApi,
    private readonly clientId = CLIENT_ID,
  ) {}

  async list<T>(kind: DocKind): Promise<Doc<T>[]> {
    const docs = await this.api.list<T>(kind);
    for (const d of docs) this.revs.set(`${kind}/${d.id}`, d.rev);
    return docs;
  }

  /** Which documents exist. Asking for one that does not is an error in the browser's console. */
  async ids(kind: DocKind): Promise<string[]> {
    return this.api.ids ? this.api.ids(kind) : (await this.list(kind)).map((d) => d.id);
  }

  async get<T>(kind: DocKind, id: string): Promise<Doc<T> | null> {
    try {
      const doc = await this.api.get<T>(kind, id);
      this.revs.set(`${kind}/${id}`, doc.rev);
      return doc;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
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

  async del(kind: DocKind, id: string): Promise<void> {
    const key = `${kind}/${id}`;
    const p = this.pending.get(key);
    if (p?.timer) clearTimeout(p.timer);
    this.pending.delete(key);
    this.failed.delete(key);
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
  onChange(kind: DocKind, fn: (id: string, rev: number, remote: boolean) => void): Unsub {
    return this.events.on(kind, (c) => fn(c.id, c.deleted ? 0 : c.rev, c.remote));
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

  /** Sends all waiting writes now. */
  flush(): Promise<unknown> {
    const jobs: Promise<unknown>[] = [];
    for (const [key, p] of this.pending) {
      if (p.sending) continue;
      if (p.timer) clearTimeout(p.timer);
      p.timer = null;
      jobs.push(this.send(key, p));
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
    for (const [key, f] of this.failed) {
      if (this.pending.has(key)) continue;
      // It is old by now: what somebody else has stored since is not written over with it.
      this.put(f.kind, f.id, f.data, { merge: f.merge ?? ((server) => server) }).catch(() => undefined);
    }
    while (this.pending.size > 0 && !late) {
      void this.flush();
      await new Promise((r) => setTimeout(r, 25));
    }
    clearTimeout(timer);
    return this.pending.size === 0 && this.failed.size === 0 && this.missed.size === 0;
  }

  /** Forgets everything; `saved` comes first where nothing is to be lost. */
  reset(): void {
    this.failed.clear();
    for (const p of this.pending.values()) if (p.timer) clearTimeout(p.timer);
    this.pending.clear();
    this.revs.clear();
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
    const { data, merge, waiters } = p;
    p.waiters = [];
    let doc: Doc<unknown> | null = null;
    let error: unknown;
    try {
      doc = await this.write(key, p.kind, p.id, data, merge);
      this.revs.set(key, doc.rev);
    } catch (err) {
      error = err;
    }
    p.sending = false;
    if (this.pending.get(key) === p) {
      if (doc) {
        this.failed.delete(key);
        this.missed.delete(key);
      } else {
        this.missed.add(key);
        if (p.kind === 'layout' || p.kind === 'drawings') this.failed.set(key, { kind: p.kind, id: p.id, data, merge });
      }
      // Written to again while this one was under way.
      if (p.waiters.length > 0) this.arm(key, p, 0);
      else this.pending.delete(key);
    }
    if (doc) {
      this.events.emit(p.kind, { id: p.id, rev: doc.rev, remote: false, deleted: false });
      waiters.forEach((w) => w.resolve(doc as Doc<never>));
    } else {
      waiters.forEach((w) => w.reject(error));
    }
  }

  private async write(
    key: string,
    kind: DocKind,
    id: string,
    data: unknown,
    merge: AnyMerge | undefined,
  ): Promise<Doc<unknown>> {
    try {
      return { ...(await this.api.put(kind, id, this.revs.get(key) ?? 0, data)), data };
    } catch (err) {
      const theirs = conflictDoc(err);
      if (!theirs) throw err;
      const merged = theirs.data !== null && merge ? merge(theirs.data, data) : data;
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
