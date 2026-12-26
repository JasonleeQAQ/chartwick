import { charts } from '../../chart/host';
import { docs, type DocsApi } from '../../core/docs';
import { missed } from '../../core/docs-later';
import { Emitter } from '../../core/events';
import { t } from '../../core/i18n';
import { one } from '../../core/names';
import { ApiError, CLIENT_ID, deleteDoc, getDoc, listDocs, putDoc } from '../../net/api';
import type { Doc } from '../../net/types';
import { toast } from '../../ui/toast';
import { ends } from './ends';
import { apply, inverse, newId, readPortfolio, type Op } from './model';
import type { Portfolio } from './types';

const KIND = 'portfolio';
const KEPT = one('portfolio.unsent.');
const AGAIN_MS = 5000;
/** A tab that is there writes its changes anew this often; one that has not for longer is gone. */
const ALIVE_MS = 20_000;
const GONE_MS = 90_000;

/** Where tabs have left what they could not send */
const keptKeys = (): string[] => {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(KEPT));
  } catch {
    return []; // No storage: then no tab has left anything there.
  }
};

interface Item {
  id: string;
  rev: number;
  /** As the server has it; null for one that it has not had yet */
  base: Portfolio | null;
  /** What the server does not have */
  ops: Op[];
  sending: boolean;
  /** What a new one, or one that is removed, begins with */
  first: Portfolio;
  view: Portfolio;
}

interface Kept {
  /** When the tab was there last, in ms; 0 when it has gone */
  at: number;
  /** The same in seconds, also when it has gone: after 30 days it is not sent any more (core/unsent.ts) */
  since?: number;
  items: Array<{ id: string; first: Portfolio | null; ops: Op[] }>;
}

type Follow = (fn: (id: string, rev: number, remote: boolean) => void) => () => void;

/** The portfolios of the server with the changes of this tab, which reach it one after the other. */
export class Portfolios {
  readonly events = new Emitter<{ changed: { id: string | null } }>();
  private items = new Map<string, Item>();
  private readonly steps = new WeakSet<object>();
  /** Those the user has removed here. Nothing else is a reason to delete one: that it is not among the items says nothing. */
  private removed = new Set<string>();
  private loading: Promise<void> | null = null;
  /** Whether the server's list is here: before that nobody can say whether there is a portfolio for a change. */
  private loaded = false;
  /** Counts the stops: what was asked before one says nothing about what is here after it. */
  private life = 0;
  private timer = 0;
  private alive = 0;
  private later = 0;
  private off: (() => void) | null = null;
  /** Whether changes wait because the server could not be reached */
  offline = false;
  /** Documents that this version cannot read; they stay as they are. */
  readonly unreadable = new Set<string>();

  constructor(
    private readonly api: DocsApi = { list: listDocs, get: getDoc, put: putDoc, del: deleteDoc },
    private readonly remote: Follow = (fn) => docs.onChange(KIND, fn),
    private readonly client = CLIENT_ID,
  ) {}

  /** Where this tab leaves its changes. After a stop it is another place, so that nothing is written over what lies in the old one. */
  private get own(): string {
    return KEPT + this.client + (this.life ? `.${this.life}` : '');
  }

  /** By name */
  list(): Array<{ id: string; data: Portfolio }> {
    return Array.from(this.items.values(), (x) => ({ id: x.id, data: x.view })).sort((a, b) => a.data.createdAt - b.data.createdAt || a.data.name.localeCompare(b.data.name));
  }

  get(id: string): Portfolio | undefined {
    return this.items.get(id)?.view;
  }

  /** The revision that has all of this tab's changes; 0 while some are on their way */
  revOf(id: string): number {
    const x = this.items.get(id);
    return x && x.ops.length === 0 ? x.rev : 0;
  }

  waiting(): boolean {
    return Array.from(this.items.values()).some((x) => x.ops.length > 0 || x.base === null);
  }

  /** Reads them once; again after a failure */
  load(): Promise<void> {
    if (this.loading) return this.loading;
    const reading: Promise<void> = this.read().catch((err: unknown) => {
      if (this.loading === reading) this.loading = null;
      throw err;
    });
    return (this.loading = reading);
  }

  private async read(): Promise<void> {
    const life = this.life;
    const all = await this.api.list<unknown>(KIND);
    if (life !== this.life) throw new Error('stopped');
    for (const d of all) this.take(d.id, d.rev, d.data);
    this.loaded = true;
    this.off ??= this.follow();
    this.adopt();
    this.events.emit('changed', { id: null });
  }

  private follow(): () => void {
    const off = this.remote((id, rev, remote) => {
      if (!remote) return;
      const x = this.items.get(id);
      if (rev === 0) {
        // Removed in another tab; what was entered here since brings it back.
        if (!x || x.ops.length > 0) return;
        this.items.delete(id);
        this.events.emit('changed', { id });
      } else if (!x || rev > x.rev) void this.fetch(id);
    });
    const look = missed.on('docs', () => void this.refresh().catch(() => undefined));
    const online = (): void => void this.sendAll();
    // Whoever comes next, perhaps this page loaded anew, need not wait to see whether this tab is alive.
    const gone = (): void => this.keep(0);
    const back = (): void => this.keep();
    window.addEventListener('online', online);
    window.addEventListener('pagehide', gone);
    window.addEventListener('pageshow', back);
    return () => {
      off();
      look();
      window.removeEventListener('online', online);
      window.removeEventListener('pagehide', gone);
      window.removeEventListener('pageshow', back);
    };
  }

  /** What was missed while there was no connection */
  async refresh(): Promise<void> {
    if (!this.loading) return this.load();
    await this.loading;
    const life = this.life;
    const all = await this.api.list<unknown>(KIND);
    if (life !== this.life) return;
    const there = new Set(all.map((d) => d.id));
    for (const d of all) if (d.rev !== this.items.get(d.id)?.rev) this.take(d.id, d.rev, d.data);
    for (const x of Array.from(this.items.values())) if (!there.has(x.id) && x.ops.length === 0 && x.base) this.items.delete(x.id);
    this.events.emit('changed', { id: null });
  }

  private async fetch(id: string): Promise<void> {
    const life = this.life;
    try {
      const d = await this.api.get<unknown>(KIND, id);
      if (life !== this.life) return;
      this.take(id, d.rev, d.data);
      this.events.emit('changed', { id });
    } catch {
      // The next change, or the next look, brings it.
    }
  }

  private take(id: string, rev: number, data: unknown): void {
    const x = this.items.get(id);
    if (x && x.rev > rev) return;
    const base = readPortfolio(data);
    if (!base) return void this.unreadable.add(id);
    this.unreadable.delete(id);
    const ops = x?.ops ?? [];
    this.items.set(id, { id, rev, base, ops, sending: x?.sending ?? false, first: base, view: apply(base, ops) });
  }

  create(data: Portfolio): string {
    const id = newId('p-');
    this.add(id, data);
    this.step(t('pf.undo.create', { name: data.name }), () => void this.remove(id, false), () => this.add(id, this.items.get(id)?.view ?? data));
    return id;
  }

  private add(id: string, data: Portfolio): void {
    this.removed.delete(id);
    this.items.set(id, { id, rev: 0, base: null, ops: [], sending: false, first: data, view: data });
    this.keep();
    this.events.emit('changed', { id });
    void this.send(id);
  }

  /** Removes one, with a way back */
  async remove(id: string, undoable = true): Promise<void> {
    const x = this.items.get(id);
    if (!x) return;
    this.items.delete(id);
    this.removed.add(id);
    this.keep();
    this.events.emit('changed', { id });
    const life = this.life;
    try {
      await this.api.del(KIND, id);
    } catch (err) {
      if (life !== this.life) return;
      if (err instanceof ApiError && err.status === 404) return;
      this.removed.delete(id);
      this.items.set(id, x);
      this.keep();
      this.events.emit('changed', { id });
      toast({ title: t('pf.notRemoved', { name: x.view.name }), body: (err as Error).message, kind: 'error' });
      return;
    }
    if (!undoable) return;
    const back = (): void => this.add(id, x.view);
    const undo = this.step(t('pf.undo.remove', { name: x.view.name }), back, () => void this.remove(id, false));
    toast({ title: t('pf.removed', { name: x.view.name }), action: { label: t('cmd.undo'), run: undo }, timeout: 10_000 });
  }

  /** Changes one as a step that can be undone; gives what undoes it */
  change(id: string, ops: Op[], label: string): (() => void) | null {
    const x = this.items.get(id);
    if (!x || ops.length === 0) return null;
    const back = inverse(x.view, ops);
    if (back.length === 0) return null;
    this.run(id, ops);
    return this.step(label, () => this.run(id, back), () => this.run(id, ops));
  }

  /** Takes back the last step, or does it again, if it is one of a portfolio: a change of the chart behind the page must not go unseen. */
  back(redo = false): void {
    const stack = charts.host?.undo;
    const entry = redo ? stack?.next : stack?.last;
    if (!stack || !entry || !this.steps.has(entry)) return;
    if (redo) stack.redo();
    else stack.undo();
  }

  private step(label: string, undo: () => void, redo: () => void): () => void {
    const entry = { label, undo, redo };
    const stack = charts.host?.undo;
    this.steps.add(entry);
    stack?.push(entry);
    return () => (stack?.last === entry ? stack.undo() : undo());
  }

  private run(id: string, ops: Op[]): void {
    const x = this.items.get(id);
    if (!x) return;
    x.ops.push(...ops);
    x.view = apply(x.view, ops);
    this.keep();
    this.events.emit('changed', { id });
    void this.send(id);
  }

  private async sendAll(): Promise<void> {
    window.clearTimeout(this.timer);
    this.timer = 0;
    await Promise.all(Array.from(this.items.keys(), (id) => this.send(id)));
  }

  /** One request at a time for each; what is changed meanwhile goes with the next. */
  private async send(id: string): Promise<void> {
    const x = this.items.get(id);
    if (!x || x.sending || (x.ops.length === 0 && x.base)) return;
    x.sending = true;
    const life = this.life;
    const mine = x.ops;
    const n = mine.length;
    const ops = mine.slice();
    try {
      const d = await this.write(id, ops);
      // Stopped meanwhile: that it is not here does not mean that it was removed. What was kept is sent once more.
      if (life !== this.life) return;
      const now = this.items.get(id);
      if (!now) {
        // The user removed it while this was on its way, and it has just made it again.
        if (this.removed.has(id)) await this.api.del(KIND, id);
        return;
      }
      // Removed and brought back meanwhile: that one has changes of its own, and sends them itself.
      if (now.ops !== mine) return;
      now.ops = mine.slice(n);
      now.sending = false;
      if (d.rev >= now.rev) Object.assign(now, { rev: d.rev, base: d.data, first: d.data });
      now.view = apply(now.base ?? now.first, now.ops);
      this.offline = false;
      this.keep();
      this.events.emit('changed', { id });
      if (now.ops.length > 0) void this.send(id);
    } catch (err) {
      const now = this.items.get(id);
      if (life !== this.life || now?.ops !== mine) return;
      now.sending = false;
      this.failed(id, err);
    }
  }

  /** Stores the newest version there is with the changes done on it. */
  private async write(id: string, ops: readonly Op[]): Promise<Doc<Portfolio>> {
    const life = this.life;
    for (let tries = 0; ; tries++) {
      const x = this.items.get(id);
      if (!x) throw new Error('removed');
      const data = apply(x.base ?? x.first, ops);
      try {
        return { ...(await this.api.put<Portfolio>(KIND, id, x.rev, data)), data };
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409) || tries > 8 || life !== this.life) throw err;
        const { doc } = (err.body ?? {}) as { doc?: Doc<unknown> | null };
        const now = this.items.get(id);
        if (doc) this.take(id, doc.rev, doc.data);
        // Another tab has removed it. What was entered here brings it back.
        else if (now) Object.assign(now, { rev: 0, base: null, first: now.base ?? now.first });
      }
    }
  }

  private failed(id: string, err: unknown): void {
    const status = err instanceof ApiError ? err.status : 0;
    // Nothing that waiting would help with: say it, and keep what was entered.
    if (status === 413 || status === 507 || status === 400) {
      toast({ title: t('pf.notSaved', { name: this.get(id)?.name ?? '' }), body: (err as Error).message, kind: 'error', timeout: 0 });
      return;
    }
    if (!this.offline) toast({ title: t('pf.waits'), kind: 'error', timeout: 6000 });
    this.offline = true;
    this.events.emit('changed', { id });
    if (!this.timer) this.timer = window.setTimeout(() => void this.sendAll(), AGAIN_MS);
  }

  /** What the server does not have is kept in the browser: a tab may be closed before it is sent. */
  private keep(at = Date.now()): void {
    const items = Array.from(this.items.values())
      .filter((x) => x.ops.length > 0 || !x.base)
      .map((x) => ({ id: x.id, first: x.base ? null : x.first, ops: x.ops }));
    try {
      if (items.length === 0) localStorage.removeItem(this.own);
      else localStorage.setItem(this.own, JSON.stringify({ at, since: Date.now() / 1000, items } satisfies Kept));
    } catch {
      // No room or no storage: the page still has it.
    }
    window.clearTimeout(this.alive);
    if (items.length > 0 && at > 0) this.alive = window.setTimeout(() => this.keep(), ALIVE_MS);
  }

  /**
   * Sends everything before the user signs out, also what a closed tab has left, and waits for it at most this long.
   * True when nothing is left; false also when that cannot be known.
   */
  async saved(most = 3000): Promise<boolean> {
    const done = (): boolean => !this.waiting() && keptKeys().length === 0;
    if (done()) return true;
    // By a timer, not by the clock, which may be put back meanwhile.
    let late = false;
    const over = new Promise<void>((r) => setTimeout(() => ((late = true), r()), most));
    await Promise.race([this.load().catch(() => undefined), over]);
    this.adopt();
    void this.sendAll();
    // Other tabs that are there send their own.
    while (this.loaded && !late && !done()) await new Promise((r) => setTimeout(r, 50));
    return done();
  }

  /**
   * Sends what tabs that are gone could not, and this one before it was stopped. Done twice it changes nothing more.
   * A change leaves its place only when it was taken over: one whose portfolio is not here stays.
   */
  private adopt(): void {
    if (!this.loaded) return;
    let wait = 0;
    for (const key of keptKeys().filter((k) => k !== this.own)) {
      try {
        const kept = JSON.parse(localStorage.getItem(key) ?? 'null') as Kept | null;
        if (!Array.isArray(kept?.items)) continue; // of another version, perhaps
        const age = Date.now() - kept.at;
        if (age < GONE_MS) {
          wait = Math.max(wait, GONE_MS - age);
          continue;
        }
        const left = kept.items.filter((k) => {
          if (this.items.has(k.id)) this.run(k.id, k.ops);
          else if (k.first) this.add(k.id, apply(k.first, k.ops));
          else return true;
          return false;
        });
        if (left.length === kept.items.length) continue;
        if (left.length > 0) localStorage.setItem(key, JSON.stringify({ ...kept, items: left } satisfies Kept));
        else localStorage.removeItem(key);
        this.keep(); // there may have been no room for both
      } catch {
        // It stays where it is.
      }
    }
    window.clearTimeout(this.later);
    if (wait > 0) this.later = window.setTimeout(() => this.adopt(), wait + 1000);
  }

  stop(): void {
    // For whoever signs in next, perhaps on this same page, there is no tab any more that has these.
    if (this.waiting()) this.keep(0);
    window.clearTimeout(this.timer);
    window.clearTimeout(this.alive);
    window.clearTimeout(this.later);
    this.timer = 0;
    this.off?.();
    this.off = null;
    this.items.clear();
    this.removed.clear();
    this.loading = null;
    this.loaded = false;
    this.offline = false;
    this.life++;
    this.events.clear();
  }
}

export const portfolios = new Portfolios();
ends.add(() => portfolios.stop());
