import type { Doc, DocKind } from '../net/types';
import { ApiError } from '../net/api-first';
import type { DocStore, Failed, Keeper } from './docs';
import { deepEqual } from './equal';
import { Emitter } from './events';
import { KEY, keptDocs, type KeptDoc } from './kept-docs';
import { tooOld } from './too-old';
import { passes, waiting } from './waiting';

const AGAIN_MS = 5000;
const AGAIN_MOST_MS = 60_000;

/** No server will ever take it, and whoever shows it has said so. */
const hopeless = (err: unknown): boolean => [400, 413].includes((err as Partial<ApiError> | null)?.status ?? 0);

/** What the server did not take is sent again after a while, and lies in the browser until it is stored. */
export class Resender implements Keeper {
  private again: ReturnType<typeof setTimeout> | undefined;
  private pause = AGAIN_MS;
  /** Merged with what others had stored, which whoever shows it may not have read yet */
  private readonly unread = new Set<string>();

  /** `arrives`: whether this is on its way and very probably arrives, also when the page is closed now */
  constructor(
    private readonly docs: DocStore,
    private readonly arrives: (data: unknown) => boolean = () => false,
  ) {}

  keep({ kind, id, data, base }: Omit<Failed, 'error'>, rev: number): void {
    const key = `${kind}/${id}`;
    // Without a revision it is refused, and nobody is left to merge it.
    const blind = this.unread.has(key) && !this.docs.revs.has(key);
    const goes = !blind && !this.docs.failed.has(key) && this.arrives(data);
    keptDocs.keep(this.docs.clientId, { kind, id, data, base, sent: goes ? rev : undefined });
  }

  failed(key: string, f: Failed): void {
    const again = passes(f.error);
    waiting.set(key, again ? f.error : null);
    if (hopeless(f.error)) return keptDocs.drop(this.docs.clientId, f);
    keptDocs.keep(this.docs.clientId, f);
    if (!again) return;
    clearTimeout(this.again);
    this.again = setTimeout(() => this.resend(), this.pause);
    this.pause = Math.min(this.pause * 2, AGAIN_MOST_MS);
  }

  settled(key: string, d: Pick<KeptDoc, 'kind' | 'id'>): void {
    if (this.docs.failed.size === 0) this.pause = AGAIN_MS;
    keptDocs.drop(this.docs.clientId, d);
    waiting.set(key, null);
  }

  /** Also when the connection is back. `all`: also what the server has refused. */
  resend(all = false): void {
    clearTimeout(this.again);
    for (const f of this.docs.failed.values()) {
      if (this.docs.isDirty(f.kind, f.id) || !(all || passes(f.error))) continue;
      // It is old by now: what somebody else has stored since is not written over with it.
      void this.docs.put(f.kind, f.id, f.data, { merge: f.merge ?? ((server) => server), base: f.base }).then(
        // Whoever shows it was told that it failed. What is changed there before it has read the merged one does not have
        // what others did: it must run into the 409.
        (d) => {
          const key = `${f.kind}/${f.id}`;
          this.unread.add(key);
          this.docs.revs.delete(key);
          this.docs.tell(f.kind, f.id, d.rev);
        },
        () => undefined,
      );
    }
  }

  stop(): void {
    clearTimeout(this.again);
    this.pause = AGAIN_MS;
  }
}

/** For whoever reads documents without `docs.list`: some changes of others may not have been heard of. */
export const missed = new Emitter<{ docs: void }>();

/** The connection was gone: tells of everything that other pages have changed, made or deleted meanwhile. */
export async function catchUp(docs: DocStore): Promise<void> {
  missed.emit('docs', undefined);
  await Promise.all(Array.from(docs.read, async (kind) => {
    const before = new Map(docs.revs);
    const now = new Map((await (docs.api.revs ?? docs.api.list)(kind)).map((d) => [d.id, d.rev]));
    /** Stored or read by this page since it asked: the answer may be from before that. */
    const later = (key: string): boolean => docs.revs.get(key) !== before.get(key);
    for (const [id, rev] of now) if (docs.revs.get(`${kind}/${id}`) !== rev && !later(`${kind}/${id}`)) docs.tell(kind, id, rev);
    for (const key of Array.from(docs.revs.keys())) {
      const id = key.startsWith(`${kind}/`) ? key.slice(kind.length + 1) : '';
      // One that is on its way is put there again.
      if (!id || now.has(id) || docs.waits(kind, id) || later(key)) continue;
      docs.revs.delete(key);
      docs.tell(kind, id, 0);
    }
  }));
}

/**
 * Merges what an earlier page could not send. `base` is what it had given to `put`; `newer`: somebody has stored
 * something after that page kept it, so where both changed the same, the server's is the later word.
 */
export type Recover = (server: unknown, mine: unknown, base: unknown, newer: boolean) => unknown;

interface Kept {
  doc: KeptDoc;
  page: string;
  /** Its page has not kept something newer in its place since. */
  same(): boolean;
}

/** Of all pages, also of those that are closed */
function allKept(): Kept[] {
  const out: Kept[] = [];
  try {
    for (const k of Object.keys(localStorage)) {
      const [, page, kind, id] = k.startsWith(KEY) ? (/^([^/]*)\/([^/]*)\/(.*)$/.exec(k.slice(KEY.length)) ?? []) : [];
      if (!page) continue;
      const text = localStorage.getItem(k);
      const { data, base, at, sent } = JSON.parse(text ?? '{}') as Partial<KeptDoc>;
      if (tooOld(at)) localStorage.removeItem(k);
      else if (data !== undefined) out.push({ page, doc: { kind: kind as DocKind, id, data, base, at, sent }, same: () => localStorage.getItem(k) === text });
    }
  } catch {
    return out;
  }
  return out;
}

/**
 * It very probably arrived, so what the server has from after it is the later word, also that it is gone. The first save
 * after it was this one, or the reason why it was refused. One that was new and is gone may never have arrived either.
 * Not so for drawings: each has its own time, and those that were deleted are known, so merging them is always right.
 */
const overtaken = (k: KeptDoc, there: Doc<unknown> | null): boolean =>
  k.kind !== 'drawings' && k.sent !== undefined && (there ? there.rev > k.sent + 1 && there.updatedAt > (k.at ?? 0) : k.sent > 0);

/** Whether the server has all of it: when merging once more changes nothing, as this page may be writing there too. */
async function bring(docs: DocStore, k: KeptDoc, merge: Recover): Promise<boolean> {
  for (let tries = 0; tries < 8; tries++) {
    const there = (await docs.ids(k.kind)).includes(k.id) ? await docs.api.get<unknown>(k.kind, k.id) : null;
    if (tries === 0 && overtaken(k, there)) return true;
    const all = there ? merge(there.data, k.data, k.base, there.updatedAt > (k.at ?? 0)) : k.data;
    if (there && deepEqual(all, there.data)) {
      if (tries > 0) docs.tell(k.kind, k.id, there.rev);
      return true;
    }
    // Straight to the server: what this page has waiting for the same document would take its place.
    await docs.api.put(k.kind, k.id, there?.rev ?? 0, all).catch((err: unknown) => {
      if (!(err instanceof ApiError && err.status === 409)) throw err;
    });
  }
  return false;
}

/** Sends what earlier pages had to leave in the browser, merged with what the server has by now; `how` by kind. */
export async function recover(docs: DocStore, how: Partial<Record<DocKind, Recover>>): Promise<void> {
  for (const { doc: k, page, same } of allKept()) {
    const merge = how[k.kind];
    /** Kept by this very page, which still has it */
    const own = (): boolean => page === docs.clientId && docs.waits(k.kind, k.id);
    if (!merge || own()) continue;
    try {
      if ((await bring(docs, k, merge)) && !own() && same()) keptDocs.drop(page, k);
    } catch {
      // It stays for the next page, or for this one's next break.
    }
  }
}
