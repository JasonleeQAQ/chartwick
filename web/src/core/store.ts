import type { AppState } from '../net/types';
import { deepEqual, shareStructure } from './equal';
import type { Unsub } from './events';
import type { mergeState } from './merge';
import { debounce } from './scheduler';
import { unsaved } from './unsaved';
import type { takeUnsaved } from './unsaved-left';
import { waiting } from './waiting';

export type { AppState };

/** The state as the server sends it; the tag names it, see docs/API.md. */
export type ServerState = AppState & { tag?: string };

export interface StateApi {
  /** Saves what is based on the state with this tag; a refusal has the status 409 and the stored state in its `body`. */
  put(state: AppState, base: string): Promise<ServerState | undefined>;
  /** This page, for what it keeps in the browser while it cannot save */
  id?: string;
  /** Whether this state is on its way and very probably arrives, also when the page is closed now */
  arrives?(state: AppState): boolean;
  /** The server does not take the state, for this reason */
  refused?(why: string): void;
}

const EMPTY: AppState = {
  version: 2,
  activeWatchlist: '',
  watchlists: [],
  prefs: {},
  activeLayout: '',
};

const SAVE_MS = 250;
const RETRY_MS = 4000;
const RETRY_MOST_MS = 60_000;
/** Its name among what waits to be sent */
const PART = 'state';

/** Whether `next` is a later state than the one with the tag `now`. Tags of two starts of the server cannot be compared. */
function later(next: string, now: string): boolean {
  const [a, n] = next.split('-');
  const [b, m] = now.split('-');
  return a !== b || Number(n) > Number(m);
}

/**
 * User state. Updates are immutable and keep the identity of everything that did
 * not change, so selectors can be compared with ===. Saved with a debounce; what
 * another device saved meanwhile is taken over and what was done here done again on it (merge.ts).
 */
export class Store {
  private state: AppState = EMPTY;
  /** What the server has, as far as this tab knows. */
  private base: AppState = EMPTY;
  private tag = '';
  /** Of the state this page began with */
  private first = '';
  private subs = new Set<{ sel: (s: AppState) => unknown; last: unknown; fn: (v: never) => void }>();
  private api: StateApi | null = null;
  private sending = false;
  /** Came while a save was under way */
  private waiting: ServerState | null = null;
  /** Sent, but the answer was lost: the server may have one of these, the newest first. */
  private doubts: AppState[] = [];
  private retry: ReturnType<typeof setTimeout> | undefined;
  private wait = RETRY_MS;
  /** Loaded after the first picture; until then what another device saves waits. */
  private merge: typeof mergeState | null = null;
  private left: typeof takeUnsaved | null = null;
  private readonly save = debounce(() => void this.push(), SAVE_MS);

  /** Starts working on a state just read from the server, with what earlier pages could not save. */
  init(state: ServerState, api: StateApi | null): void {
    this.api = api;
    this.tag = this.first = state.tag ?? '';
    const next = normalizeState(state);
    this.base = next;
    this.commit(next);
    this.recover();
  }

  /** From now on states of other devices, and what earlier pages could not save, are merged. */
  useMerge(merge: typeof mergeState, left: typeof takeUnsaved): void {
    this.merge = merge;
    this.left = left;
    if (this.api) this.recover();
    const { waiting } = this;
    if (!waiting || this.sending) return;
    this.waiting = null;
    this.receive(waiting);
  }

  private recover(): void {
    const { merge } = this;
    if (!merge || !this.api?.id) return;
    const left = this.left?.(this.first);
    if (!left?.length) return;
    this.commit(shareStructure(this.state, left.reduce((s, u) => merge(normalizeState(u.base), normalizeState(u.state), s), this.state)));
    this.settle();
  }

  get(): AppState {
    return this.state;
  }

  update(fn: (s: AppState) => void): void {
    const draft = structuredClone(this.state);
    fn(draft);
    const next = shareStructure(this.state, draft);
    if (next === this.state) return;
    this.commit(next);
    this.save();
  }

  /** Something the selectors look at that is not in the state has changed. */
  look(): void {
    this.commit(this.state);
  }

  /** The state another tab saved, or the one the server has after a break. */
  receive(remote: ServerState): void {
    if (this.sending || !this.merge) {
      if (!this.waiting || later(remote.tag ?? '', this.waiting.tag ?? '')) this.waiting = remote;
      return;
    }
    this.adopt(remote);
    this.settle();
  }

  subscribe<T>(sel: (s: AppState) => T, fn: (v: T) => void): Unsub {
    const entry = { sel, last: sel(this.state) as unknown, fn: fn as (v: never) => void };
    this.subs.add(entry);
    return () => this.subs.delete(entry);
  }

  /** The server may have something else than what is here. */
  private get dirty(): boolean {
    return this.doubts.length > 0 || !deepEqual(this.state, this.base);
  }

  /** Sends a waiting change now (page is being closed, or before log-out). */
  flush(): void {
    const waits = this.api && this.dirty;
    this.save();
    this.save.flush();
    // Kept after it was sent: only then can it be said whether it arrives.
    if (waits) this.keep(true);
  }

  /** Sends what is not saved and waits until it is, at most this long: after signing out nothing should stay in the browser. */
  async saved(most = 3000): Promise<boolean> {
    let late = false;
    setTimeout(() => (late = true), most); // not by the clock, which may be put back
    this.flush();
    const left = (): boolean => !!this.api && (this.sending || this.dirty);
    while (left() && !late) await new Promise((r) => setTimeout(r, 50));
    return !left();
  }

  reset(): void {
    this.save.cancel();
    clearTimeout(this.retry);
    this.api = null;
    this.waiting = null;
    this.doubts = [];
    this.sending = false;
    this.tag = '';
    this.subs.clear();
    this.state = this.base = EMPTY;
  }

  private commit(next: AppState): void {
    this.state = next;
    for (const s of Array.from(this.subs)) {
      const v = s.sel(next);
      if (Object.is(v, s.last)) continue;
      s.last = v;
      (s.fn as (v: unknown) => void)(v);
    }
  }

  /** `goes`: it may be on its way */
  private keep(goes = false): void {
    const { api, base, state } = this;
    const sent = goes && !this.waiting && !waiting.parts.has(PART) && api?.arrives?.(state) ? this.tag : undefined;
    if (api?.id) unsaved.keep(api.id, { base, state, sent });
  }

  /** Takes over a state of the server and does on it what was done here since. */
  private adopt(remote: ServerState): void {
    const tag = remote.tag ?? '';
    if (tag && this.tag && !later(tag, this.tag)) return;
    const { merge } = this;
    if (!merge) {
      this.waiting = remote;
      return;
    }
    const next = normalizeState(remote);
    // When everything that was sent is in it, it arrived, and only what was done after that is left to do.
    this.base = this.doubts.find((d) => deepEqual(merge(this.base, d, next), next)) ?? this.base;
    this.doubts = [];
    const merged = merge(this.base, this.state, next);
    this.base = next;
    this.tag = tag;
    this.commit(shareStructure(this.state, merged));
  }

  /** The answer to a save after which nothing was done here: that is the state. */
  private exactly(saved: ServerState): void {
    this.base = normalizeState(saved);
    this.tag = saved.tag ?? '';
    this.commit(shareStructure(this.state, this.base));
  }

  /** Something is left to save, or nothing is. */
  private settle(): void {
    if (this.dirty) this.save();
    else if (this.api?.id) unsaved.drop(this.api.id);
  }

  private async push(): Promise<void> {
    const { api, state: sent } = this;
    if (!api || this.sending || !this.dirty) return;
    clearTimeout(this.retry);
    this.sending = true;
    let again = true;
    try {
      const saved = await api.put(sent, this.tag);
      if (this.api !== api) {
        if (api.id) unsaved.drop(api.id, sent);
        return;
      }
      this.base = sent;
      this.doubts = [];
      this.wait = RETRY_MS;
      waiting.set(PART, null);
      if (saved && this.state === sent) this.exactly(saved);
      else if (saved) this.adopt(saved);
    } catch (err) {
      if (this.api !== api) return;
      const { status, body, message } = err as { status?: number; body?: { state?: ServerState }; message?: string };
      if (status === 409 && body?.state) this.adopt(body.state);
      else {
        again = false;
        this.keep();
        if (status !== undefined && status < 500 && status !== 429) {
          // It would be refused again; the next change may put it right.
          waiting.set(PART, null);
          if (status !== 401) api.refused?.(message ?? '');
        } else {
          if (!this.doubts.includes(sent)) this.doubts = [sent, ...this.doubts].slice(0, 5);
          waiting.set(PART, err);
          this.retry = setTimeout(() => void this.push(), this.wait);
          this.wait = Math.min(this.wait * 2, RETRY_MOST_MS);
        }
      }
    } finally {
      if (this.api === api) {
        this.sending = false;
        const { waiting } = this;
        if (this.merge) {
          this.waiting = null;
          if (waiting) this.adopt(waiting);
          if (again || waiting) this.settle();
        } else if (!waiting && again) this.settle();
      }
    }
  }
}

export function normalizeState(raw: Partial<AppState> | null | undefined): AppState {
  const { tag: _, ...rest } = (raw ?? {}) as Partial<ServerState>;
  const watchlists = Array.isArray(raw?.watchlists) ? raw.watchlists : [];
  return {
    ...rest,
    version: 2,
    activeWatchlist: raw?.activeWatchlist ?? '',
    watchlists: watchlists.map((w) => ({
      ...w,
      sections: (w.sections ?? []).map((s) => ({ ...s, symbols: s.symbols ?? [] })),
    })),
    prefs: raw?.prefs && typeof raw.prefs === 'object' ? raw.prefs : {},
    activeLayout: raw?.activeLayout ?? '',
  };
}

export const store = new Store();

const kind = (v: unknown): string => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);

/** Free-form preferences, stored on the server and synced between tabs. */
export const prefs = {
  /** The default also in place of a value of another kind: what is stored must not stop the page. */
  get<T>(key: string, dflt: T): T {
    const v = store.get().prefs[key];
    return v === undefined || (dflt !== undefined && dflt !== null && kind(v) !== kind(dflt)) ? dflt : (v as T);
  },
  set(key: string, v: unknown): void {
    store.update((s) => {
      if (v === undefined) delete s.prefs[key];
      else s.prefs[key] = v;
    });
  },
  on(key: string, fn: (v: unknown) => void): Unsub {
    return store.subscribe((s) => s.prefs[key], fn);
  },
};
