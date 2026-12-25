import { charts, type ChartHost } from '../chart/host';
import { typesFor } from '../chart/types/registry';
import type { ChartController } from '../chart/controller';
import { MAIN } from '../chart/panes';
import { fullSettings } from '../chart/settings';
import type { ChartCellState } from '../chart/state';
import { docs, type Doc } from '../core/docs';
import { deepEqual } from '../core/equal';
import { Disposer, Emitter } from '../core/events';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { stillLeft, type Left } from '../core/left';
import { debounce } from '../core/scheduler';
import { asStartError, wantsEmpty } from '../core/start';
import { prefs, store } from '../core/store';
import { currentTheme, onTheme } from '../core/theme';
import { UndoStack } from '../core/undo';
import { passes } from '../core/waiting';
import type { ComparePlugin } from '../chart/compare/manager';
import { morePlugins } from '../chart/plugins';
import { indicatorsOf } from '../indicators/manager';
import { h, isPhone } from '../ui/dom';
import { icon } from '../ui/icons';
import { toast } from '../ui/toast';
import { arrangement, ARRANGEMENTS, cellCount, type Sizes } from './arrangements';
import { Cell } from './cell';
import { isGroup, type GroupId } from './groups';
import { Grid } from './grid';
import { chartOfHash, defaultLayout, glance, layoutOfHash, MOST_CELLS, newCell, normalizeLayout, sharedPart, storedLayout, type LayoutDoc, type LayoutSync } from './model';
import type { applyState } from './edits';
import { mergeLayout } from './merge';
import { Parked } from './parked';
import { ViewSync } from './view-sync';
import { switchAll, type Next } from './step';
import './messages';
import './layout.css';

interface WorkspaceEvents {
  /** Another chart is active, or the active one shows something else */
  active: ChartController | null;
  /** Charts were made or removed */
  cells: void;
  /** Name, arrangement or sync of the open layout */
  layout: void;
  /** The list of stored layouts */
  layouts: void;
  /** What of the open layout could not be restored */
  left: void;
}

const SAVE_MS = 900;
const AUTO = 'layoutAutosave';
const RECENT = 'layoutRecent';

/** Address that opens a layout; works for whoever is signed in here. */
export const layoutLink = (id: string): string => `${location.origin}${location.pathname}#layout=${encodeURIComponent(id)}`;

/** Address that opens one chart, beside whatever layout is open. */
export const chartLink = (symbol: string, tf: string): string => `${location.origin}${location.pathname}#${new URLSearchParams({ symbol, tf })}`;

/** The layout named in the address, once: later reloads open what was open last. */
function linkedLayout(): string {
  const id = layoutOfHash(location.hash);
  if (id === null) return '';
  history.replaceState(null, '', location.pathname);
  return id;
}

/** The open layout: its charts, which one is active, what they share, and storing all of it. */
export class Workspace implements ChartHost {
  readonly el = h('div', { class: 'workspace' });
  readonly events = new Emitter<WorkspaceEvents>();
  readonly undo = new UndoStack();
  id = '';
  // From here to `view` it is for layout/edits.ts too, and for nobody else.
  doc: LayoutDoc = defaultLayout('');
  cells: Cell[] = [];
  /** Charts the arrangement has no place for at the moment */
  spare: ChartCellState[] = [];
  /** Closed charts that a step back would bring again */
  readonly parked = new Parked<Cell>(this);
  at = 0;
  big = false;
  last: LayoutDoc | null = null;
  /** By id: what the server had when it was last heard of. What differs from it was changed here. */
  readonly agreed = new Map<string, LayoutDoc>();
  /** Layouts that another page has changed while a write of this one was on its way. */
  private readonly behind = new Set<string>();
  /** Loaded after the first picture; until then what another page has changed makes the charts anew. */
  private apply: typeof applyState | null = null;
  stored = new Map<string, Doc<LayoutDoc>>();
  readonly grid = new Grid((sizes) => this.setSizes(sizes));
  private readonly pager = h('div', { class: 'cell-pager', hidden: true, data: { lift: '' } });
  private off = new Disposer();
  /** Without autosave the change only shows in the top bar. */
  readonly saveSoon = debounce(() => (this.autosave ? void this.store() : this.events.emit('layout', undefined)), SAVE_MS);
  readonly view = new ViewSync(() => this.all(), () => this.doc.sync);

  constructor() {
    this.el.append(this.grid.el, this.pager);
  }

  // --- Life cycle ---------------------------------------------------------------

  async mount(): Promise<void> {
    this.off = new Disposer();
    charts.use(this);
    let phone = isPhone();
    this.off.add(
      docs.onChange('layout', (id, rev, remote, mine) => (remote ? void this.onDoc(id, rev) : mine && this.agreed.set(id, mine as LayoutDoc))),
      onTheme(() => this.all().forEach((c) => c.setTheme(this.theme()))),
    );
    this.off.listen(window, 'resize', () => {
      if (phone === isPhone()) return;
      phone = isPhone();
      this.arrange();
    });
    const list = await docs.list<LayoutDoc>('layout');
    this.stored = new Map(list.map((d) => [d.id, d]));
    const wanted = linkedLayout() || store.get().activeLayout;
    const empty = wantsEmpty();
    if (!empty) await typesFor(this.first(wanted)?.data);
    try {
      if (empty) void this.create(defaultLayout(t('layout.empty')));
      else this.openFirst(wanted);
    } catch (err) {
      // Nothing of what is half there may be stored.
      this.forget();
      throw asStartError(err);
    }
  }

  unmount(): void {
    this.flush();
    this.off.dispose();
    this.closeCells();
    this.undo.clear();
    this.events.clear();
    this.stored.clear();
    this.agreed.clear();
    this.id = '';
    this.last = null;
    charts.use(null);
    this.el.remove();
  }

  theme = currentTheme;

  /** From now on what another page has changed goes into the charts there are. */
  useApply(apply: typeof applyState): void {
    this.apply = apply;
  }

  /** The wanted layout, or the newest one */
  private first = (wanted: string): Doc<LayoutDoc> | undefined => this.stored.get(wanted) ?? Array.from(this.stored.values()).sort((a, b) => b.updatedAt - a.updatedAt)[0];

  openFirst(wanted: string): void {
    const d = this.first(wanted);
    const one = chartOfHash(location.hash);
    if (one) return this.showLoose(one, normalizeLayout(d?.data));
    if (d) this.open(d.id);
    else void this.create(defaultLayout(t('layout.first')), 'default');
  }

  /**
   * One chart that belongs to no layout, looking like the active one of a layout. It has no id, so
   * nothing is stored; the address keeps it over a reload until a layout is opened.
   */
  private showLoose(one: { symbol: string; tf?: string }, like: LayoutDoc): void {
    const { range: _r, barSpacing: _b, compares: _c, group: _g, left: _l, ...look } = like.charts[like.active];
    this.show('', { ...defaultLayout(t('layout.loose')), charts: [newCell('c1', { ...look, symbol: one.symbol, tf: one.tf ?? look.tf })] });
  }

  /** Whether the chart on screen belongs to no layout. */
  get loose(): boolean {
    return this.id === '';
  }

  // --- Stored layouts --------------------------------------------------------------

  list(): Array<{ id: string; name: string; symbol: string; tf: string; grid: string; updatedAt: number }> {
    return Array.from(this.stored.values(), (d) => {
      const l = d.id === this.id ? glance({ ...this.doc, active: 0, charts: [this.cells[this.at]?.snapshot()] }) : glance(d.data);
      return { ...l, id: d.id, name: l.name || d.id, updatedAt: d.updatedAt };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  get name(): string {
    return this.doc.name;
  }

  nameOf = (id: string): string => (id === this.id ? this.doc.name : glance(this.stored.get(id)?.data).name);

  /** Layouts opened last, the newest first */
  recent = (): string[] => prefs.get<string[]>(RECENT, []).filter((id) => this.stored.has(id));

  open(id: string): void {
    const d = this.stored.get(id);
    if (!d || id === this.id) return;
    this.flush();
    this.show(id, normalizeLayout(d.data, id));
  }

  /** Stores a new layout and opens it. */
  create(l: LayoutDoc, id = `l-${Date.now().toString(36)}`): Promise<string> {
    this.flush();
    this.stored.set(id, { id, rev: 0, updatedAt: Date.now() / 1000, data: l });
    this.show(id, normalizeLayout(l));
    this.events.emit('layouts', undefined);
    return this.put(id, l).then(() => id);
  }

  /** Whether it is stored; if not, a message has said so, or it is sent again by itself. */
  async put(id: string, data: LayoutDoc, byHand = false): Promise<boolean> {
    const old = this.stored.get(id);
    // Opened again before the server has answered, it goes on from here.
    if (old) this.stored.set(id, { ...old, data });
    const merge = (server: LayoutDoc, mine: LayoutDoc, base?: LayoutDoc): LayoutDoc => (base && Array.isArray(server.charts) ? mergeLayout(base, mine, server) : mine);
    try {
      const d = await docs.put('layout', id, data, { merge, base: this.agreed.get(id) });
      const known = this.stored.get(id);
      if (known) this.stored.set(id, { ...known, rev: d.rev, updatedAt: d.updatedAt, data: known.data === data ? d.data : known.data });
      if (d.data !== data) {
        docs.merged('layout', id, d.rev);
        await typesFor(d.data);
        if (docs.isDirty('layout', id)) this.behind.add(id);
        else if ((docs.revs.get(`layout/${id}`) ?? 0) < d.rev) {
          docs.seen('layout', d);
          if (id === this.id) this.follow(normalizeLayout(d.data, id));
        }
      }
      return true;
    } catch (err) {
      if (this.stored.has(id) && (byHand || !passes(err))) toast({ title: t('layout.saveFailed', { error: (err as Error).message }), kind: 'error' });
      if (byHand) {
        docs.giveUp('layout', id);
        if (old && this.stored.get(id)?.data === data) this.stored.set(id, old);
      }
      return false;
    } finally {
      if (!docs.isDirty('layout', id) && this.behind.delete(id)) void this.onDoc(id, 1);
    }
  }

  /** Whether changes are stored by themselves */
  get autosave(): boolean {
    return prefs.get(AUTO, true);
  }
  set autosave(on: boolean) {
    // What was changed until now is still stored by itself.
    this.flush();
    prefs.set(AUTO, on);
    if (on) void this.store();
    this.events.emit('layout', undefined);
  }

  /** Changes wait for "Save". */
  get unsaved(): boolean {
    return !this.autosave && this.id !== '' && this.last !== null && !deepEqual(this.snapshot(), this.last);
  }

  /** Saves if anything differs from what is stored. False when that failed: the changes then still wait. */
  async store(): Promise<boolean> {
    this.saveSoon.cancel();
    const before = this.last;
    if (!this.id || !before) return true;
    const now = this.snapshot();
    const id = this.id;
    // Then the server does not have what `last` says.
    const failed = docs.failed.has(`layout/${id}`);
    if (deepEqual(now, before) && !failed) return true;
    this.last = now;
    if (!this.autosave) this.events.emit('layout', undefined);
    const ok = await this.put(id, now, !this.autosave);
    // What failed is sent again by itself and arrives then: to go back to what was there before is a change as well.
    if (!ok && this.last === now && !docs.failed.has(`layout/${id}`)) {
      this.last = (failed && this.agreed.get(id)) || before;
      this.events.emit('layout', undefined);
    }
    this.events.emit('layouts', undefined);
    return ok;
  }

  /** Stores what autosave has not stored yet; `docs.flush()` sends it at once. */
  flush(): void {
    if (this.autosave) void this.store();
  }

  /** The server got other layouts than this page has: nothing of what is on screen is stored any more. */
  forget(): void {
    this.saveSoon.cancel();
    this.last = null;
  }

  /** Another page has changed it, or deleted it when `rev` is 0. */
  private async onDoc(id: string, rev: number): Promise<void> {
    if (rev === 0) {
      this.agreed.delete(id);
      this.stored.delete(id);
      if (id === this.id) {
        this.id = '';
        this.openFirst('');
      }
    } else {
      const known = docs.revs.get(`layout/${id}`);
      // Without a connection it is told once more after the break.
      const d = await docs.peek<LayoutDoc>('layout', id).catch(() => null);
      if (!d) return;
      await typesFor(d.data);
      // Something newer was stored or read here since this was asked for, and this may be from before that.
      const now = docs.revs.get(`layout/${id}`) ?? 0;
      if (now !== known && d.rev <= now) return;
      const [open, dirty] = [id === this.id, docs.isDirty('layout', id)];
      if (dirty) this.behind.add(id);
      // What waits here is merged with it when it is sent; until then it is what one goes on from.
      else if (open || !docs.waits('layout', id)) this.stored.set(id, d);
      if (!dirty) docs.seen('layout', d);
      if (open && !dirty) {
        docs.rebase('layout', id, storedLayout(normalizeLayout(d.data, id)));
        this.follow(normalizeLayout(d.data, id));
      }
    }
    this.events.emit('layouts', undefined);
  }

  /** Another page changed this layout: take over what differs, keep what was done here since and this page's scroll position. */
  private follow(theirs: LayoutDoc): void {
    const [mine, stored, base] = [this.snapshot(), storedLayout(theirs), this.agreed.get(this.id)];
    const differ = (a: LayoutDoc | null, b: LayoutDoc): boolean => !a || !deepEqual(sharedPart(a), sharedPart(b));
    if (!differ(mine, stored)) {
      this.agreed.set(this.id, stored);
      if (!differ(this.last, stored)) return;
      this.last = stored;
      this.events.emit('layout', undefined);
      return;
    }
    // Without a change here it is theirs, at this page's place.
    const all = mergeLayout(base && differ(mine, base) ? base : mine, mine, stored);
    this.turnInto(normalizeLayout(all, this.id));
    if (differ(all, stored)) {
      this.last = stored;
      this.saveSoon();
    } else this.last = this.snapshot();
    this.agreed.set(this.id, this.last);
    this.events.emit('layout', undefined);
    this.events.emit('left', undefined);
  }

  private turnInto(next: LayoutDoc): void {
    const mine = this.snapshot();
    const ids = (l: LayoutDoc): string => l.charts.map((c) => c.id).join();
    // A chart that still waits for plugins has nothing to hand their part to.
    if (!this.apply || morePlugins.expected || mine.grid !== next.grid || ids(mine) !== ids(next)) {
      this.show(this.id, { ...next, active: Math.min(this.at, cellCount(arrangement(next.grid).tree) - 1) });
      return;
    }
    this.doc = { ...next };
    this.cells.forEach((cell, i) => {
      const s = next.charts[i];
      if (cell.chart) this.apply?.(cell.chart, s);
      cell.setLeft(s.left);
      cell.setGroup(isGroup(s.group) ? s.group : null);
    });
    this.arrange();
  }

  /** For what changes charts without being the user's doing: it is no reason to store the layout. */
  settle(fn: () => void): void {
    const before = this.last;
    const clean = this.id !== '' && deepEqual(this.snapshot(), before);
    fn();
    if (!clean) return;
    this.last = this.snapshot();
    if (deepEqual(this.agreed.get(this.id), before)) this.agreed.set(this.id, this.last);
  }

  snapshot(): LayoutDoc {
    if (this.doc.left) this.doc.left = stillLeft(this.doc, this.doc.left);
    const out: LayoutDoc = {
      ...this.doc,
      active: this.at,
      charts: [...this.cells.map((c) => c.snapshot()), ...this.spare],
    };
    if (!out.sizes) delete out.sizes;
    return storedLayout(out);
  }

  // --- Cells -------------------------------------------------------------------------

  private show(id: string, l: LayoutDoc): void {
    this.closeCells();
    this.undo.clear();
    this.id = id;
    this.doc = l;
    this.big = false;
    this.at = l.active;
    const n = cellCount(arrangement(l.grid).tree);
    this.spare = l.charts.slice(n);
    this.cells = l.charts.slice(0, n).map((c) => this.makeCell(c));
    this.arrange();
    this.last = this.snapshot();
    if (id && !docs.waits('layout', id)) this.agreed.set(id, this.last);
    if (id && chartOfHash(location.hash)) history.replaceState(null, '', location.pathname);
    if (id && store.get().activeLayout !== id) store.update((s) => (s.activeLayout = id));
    if (id && this.recent()[0] !== id) prefs.set(RECENT, [id, ...this.recent().filter((x) => x !== id)].slice(0, 8));
    this.events.emit('cells', undefined);
    this.events.emit('layout', undefined);
    this.events.emit('left', undefined);
    this.events.emit('active', this.active());
  }

  private closeCells(): void {
    for (const c of this.cells) c.destroy();
    this.cells = [];
    this.view.lead = null;
  }

  makeCell(state: ChartCellState): Cell {
    const cell = new Cell(state, { theme: this.theme, undo: this.undo, onReady: (c) => this.connect(c), onAgain: () => this.remade() });
    cell.el.addEventListener('pointerdown', () => this.setActive(this.cells.indexOf(cell)), true);
    for (const type of ['pointerdown', 'wheel', 'touchstart'] as const) {
      cell.el.addEventListener(type, () => (this.view.lead = cell.chart), { capture: true, passive: true });
    }
    cell.el.addEventListener('focusin', () => this.setActive(this.cells.indexOf(cell)));
    return cell;
  }

  /** A cell has another chart than before. */
  private remade(): void {
    this.undo.clear();
    this.saveSoon();
    this.events.emit('cells', undefined);
    this.events.emit('left', undefined);
    this.events.emit('active', this.active());
  }

  private connect(c: ChartController): void {
    c.events.on('state', () => this.saveSoon());
    c.events.on('left', () => this.events.emit('left', undefined));
    for (const k of ['symbol', 'tf', 'type', 'info'] as const) {
      c.events.on(k, () => c === this.active() && this.events.emit('active', c));
    }
    c.events.on('crosshair', (x) => {
      if (!this.doc.sync.crosshair || (x && !x.own)) return;
      for (const other of this.all()) {
        if (other !== c) other.syncCrosshair(x && { time: x.time, price: other.symbol === c.symbol ? x.price : null });
      }
    });
    c.events.on('range', () => {
      if (c === this.view.lead) this.view.follow(c);
    });
    // On the way down: a press a drawing takes for itself does not come up again, and Delete would go on in the list.
    c.root.addEventListener('pointerdown', () => c.root.focus({ preventScroll: true }), { capture: true });
  }

  /** Shows the cells the arrangement, the screen and "maximise" ask for. */
  arrange(): void {
    const one = this.cells.length > 1 && (this.big || isPhone());
    this.grid.set({
      id: this.doc.grid,
      sizes: this.doc.sizes,
      cells: this.cells.map((c) => c.el),
      only: one ? this.at : null,
    });
    this.cells.forEach((c, i) => {
      c.el.classList.toggle('active', this.cells.length > 1 && i === this.at);
      if (!one || i === this.at) c.show();
    });
    this.writePager(one);
  }

  private writePager(on: boolean): void {
    this.pager.hidden = !on;
    if (!on) return;
    const step = (d: number, name: string, tip: string): HTMLElement =>
      h('button', { type: 'button', class: 'icon-btn', tip: t(tip), on: { click: () => this.step(d) } }, icon(name));
    this.pager.replaceChildren(
      step(-1, 'chevron-left', 'layout.prevCell'),
      h('span', null, `${shortSymbol(this.cells[this.at]?.snapshot().symbol ?? '')} · ${this.at + 1}/${this.cells.length}`),
      step(1, 'chevron-right', 'layout.nextCell'),
    );
  }

  all = (): ChartController[] => this.cells.map((c) => c.chart).filter((c) => c !== null);
  active = (): ChartController | null => this.cells[this.at]?.chart ?? null;

  get count(): number {
    return this.cells.length;
  }

  setActive(i: number): void {
    if (i < 0 || i === this.at || i >= this.cells.length) return;
    this.at = i;
    this.arrange();
    this.saveSoon();
    this.events.emit('active', this.active());
  }

  step(d: number): void {
    this.setActive((this.at + d + this.cells.length) % this.cells.length);
    this.active()?.root.focus({ preventScroll: true });
  }

  get maximised(): boolean {
    return this.big;
  }

  maximise(on = !this.big, c?: ChartController): void {
    if (c) this.setActive(this.cells.findIndex((x) => x.chart === c));
    this.big = on && this.cells.length > 1;
    this.arrange();
    this.events.emit('layout', undefined);
  }

  // --- Arrangement and sync -------------------------------------------------------------

  get arrangement(): string {
    return this.doc.grid;
  }

  /** Shows a symbol in the cell with this number. */
  openInCell(symbol: string, to: number): void {
    const { chart } = this.cells[to] ?? {};
    this.setActive(to);
    if (chart) this.setSymbol(symbol, chart);
  }

  /** What each cell shows, in order */
  places = (): Array<{ symbol: string; tf: string }> => this.cells.map((c) => c.snapshot());

  indexOf = (c: ChartController): number => this.cells.findIndex((x) => x.chart === c);

  get uneven(): boolean {
    return this.doc.sizes !== undefined;
  }

  setSizes(sizes: Sizes | undefined): void {
    this.doc = { ...this.doc, sizes };
    this.saveSoon();
  }

  get sync(): LayoutSync {
    return this.doc.sync;
  }

  setSymbol(symbol: string, c = this.active() ?? undefined): void {
    if (!c) return;
    this.change(this.doc.sync.symbol ? this.all() : this.together(c), { symbol }, shortSymbol(symbol));
    const recent = prefs.get<string[]>('recentSymbols', []);
    prefs.set('recentSymbols', [symbol, ...recent.filter((s) => s !== symbol)].slice(0, 20));
  }

  setInterval(tf: string, c = this.active() ?? undefined): void {
    if (c) this.change(this.doc.sync.interval ? this.all() : this.together(c), { tf }, tf);
  }

  followInterval(c: ChartController): void {
    for (const x of this.doc.sync.interval ? this.all() : this.together(c)) if (x !== c) void x.setTF(c.tf);
  }

  // --- Groups by colour ---------------------------------------------------------------

  groupOf = (c: ChartController): GroupId | null => this.cells.find((x) => x.chart === c)?.group ?? null;

  /** The charts of its group, itself among them */
  private together(c: ChartController): ChartController[] {
    const group = this.groupOf(c);
    return group ? this.all().filter((x) => this.groupOf(x) === group) : [c];
  }

  private change(list: ChartController[], next: Next, label: string): void {
    const step = switchAll(list, next);
    if (step) this.undo.push({ label, ...step });
  }
}

export const workspace = new Workspace();
