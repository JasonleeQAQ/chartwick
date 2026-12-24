import type { IChartApi, IPaneApi, ISeriesPrimitive, Time } from 'lightweight-charts';
import { Emitter, type Unsub } from '../core/events';
import type { PaneState } from './state';
import type { AnySeries } from './types/registry';

export const MAIN = 'main';
/** Height of a collapsed pane: just its legend line. */
const COLLAPSED = 30;
const SEPARATOR = 1;
const DEFAULT_STRETCH = 0.28;

interface Pane {
  id: string;
  api: IPaneApi<Time>;
  stretch: number;
  collapsed: boolean;
  anchor: AnySeries | null;
}

export interface PaneClaim {
  panes(): Iterable<string>;
  /** A series of this feature that can hold the pane's price scale */
  anchor?(pane: string): AnySeries | null;
}

export interface PaneRect {
  id: string;
  /** Relative to the chart's root, in CSS pixels */
  top: number;
  height: number;
  left: number;
  width: number;
}

/**
 * Panes by stable id ('main', 'ind:<key>'); Lightweight Charts itself only knows
 * positions. Heights are shares; collapsed panes keep a fixed height.
 */
export class PaneManager {
  readonly events = new Emitter<{ changed: void; /** By hand; with the heights of before */ sized: PaneState[] | undefined }>();
  private panes = new Map<string, Pane>();
  private primitives = new Map<string, Set<ISeriesPrimitive<Time>>>();
  private maximised: string | null = null;
  private wanted = new Map<string, PaneState>();

  constructor(
    private readonly lwc: IChartApi,
    /** The scale is still that of another symbol: no height is a price then. */
    private readonly foreign: () => boolean = () => false,
  ) {
    this.panes.set(MAIN, this.record(MAIN, lwc.panes()[0], 1));
  }

  private record(id: string, api: IPaneApi<Time>, stretch: number): Pane {
    api.setPreserveEmptyPane(true);
    return { id, api, stretch, collapsed: false, anchor: null };
  }

  /** Remembers stored heights for panes that will be made later. */
  restore(states: readonly PaneState[] | undefined): void {
    this.wanted = new Map((states ?? []).map((p) => [p.id, p]));
    for (const p of this.panes.values()) this.applyWanted(p);
    this.applyHeights();
  }

  private applyWanted(p: Pane): void {
    const w = this.wanted.get(p.id);
    if (!w) return;
    if (w.stretch > 0) p.stretch = w.stretch;
    p.collapsed = Boolean(w.collapsed) && p.id !== MAIN;
  }

  /** Ids from top to bottom. */
  ids(): string[] {
    return Array.from(this.panes.values())
      .sort((a, b) => a.api.paneIndex() - b.api.paneIndex())
      .map((p) => p.id);
  }

  private readonly claims = new Map<string, PaneClaim>();
  /** A feature that puts series into panes says into which; `prune` keeps those. */
  claim(owner: string, claim: PaneClaim): Unsub {
    this.claims.set(owner, claim);
    return () => this.claims.delete(owner);
  }

  /** Something of the chart belongs into this pane, also while it is still on its way */
  claimed = (id: string): boolean => Array.from(this.claims.values()).some((x) => Array.from(x.panes()).includes(id));

  /** Removes the panes made for one indicator or compared symbol that nothing is in any more. */
  prune(): void {
    const used = new Set(Array.from(this.claims.values()).flatMap((x) => Array.from(x.panes())));
    for (const id of this.ids()) if (/^(ind|cmp):/.test(id) && !used.has(id)) this.remove(id);
  }

  has = (id: string): boolean => this.panes.has(id);
  /** Is there, or was when the state was stored? */
  expects = (id: string): boolean => this.panes.has(id) || this.wanted.has(id);
  api = (id: string): IPaneApi<Time> | null => this.panes.get(id)?.api ?? null;
  index = (id: string): number => this.panes.get(id)?.api.paneIndex() ?? 0;

  idAt(index: number): string | null {
    for (const p of this.panes.values()) if (p.api.paneIndex() === index) return p.id;
    return null;
  }

  ensure(id: string, stretch = DEFAULT_STRETCH): IPaneApi<Time> {
    const known = this.panes.get(id);
    if (known) return known.api;
    const p = this.record(id, this.lwc.addPane(true), stretch);
    this.panes.set(id, p);
    this.applyWanted(p);
    this.orderAsWanted(p);
    if (this.maximised) p.api.setVisible(false);
    this.applyHeights();
    this.changed();
    return p.api;
  }

  /** Puts a new pane where the stored order had it. */
  private orderAsWanted(p: Pane): void {
    const order = Array.from(this.wanted.keys());
    const mine = order.indexOf(p.id);
    if (mine < 0) return;
    const ids = this.ids();
    const before = ids.findIndex((id) => id !== p.id && order.indexOf(id) > mine);
    if (before < 0) return;
    // Not moveTo: it refuses an index until the panes have been drawn, and the first ones never were.
    for (let at = p.api.paneIndex(); at > before; at--) this.lwc.swapPanes(at, at - 1);
  }

  /** Its series must be gone (or about to be removed with it). */
  remove(id: string): void {
    const p = this.panes.get(id);
    if (!p || id === MAIN) return;
    if (this.maximised === id) this.maximise(null);
    this.wanted.set(id, this.stateOf(p));
    this.setAnchor(id, null);
    this.panes.delete(id);
    this.lwc.removePane(p.api.paneIndex());
    if (this.maximised && this.panes.size === 1) this.maximise(null);
    this.applyHeights();
    this.changed();
  }

  canMove(id: string, dir: -1 | 1): boolean {
    const to = this.index(id) + dir;
    return this.panes.has(id) && !this.maximised && to >= 0 && to < this.panes.size;
  }

  move(id: string, dir: -1 | 1): void {
    if (!this.canMove(id, dir)) return;
    const at = this.index(id);
    this.lwc.swapPanes(at, at + dir);
    this.applyHeights();
    this.changed();
  }

  /** Puts the panes into this order; ids that are not there do not count. */
  arrange(order: readonly string[]): void {
    const want = order.filter((id) => this.panes.has(id));
    const before = this.ids().join();
    want.forEach((id, to) => {
      for (let at = this.index(id); at > to; at--) this.lwc.swapPanes(at, at - 1);
    });
    if (this.ids().join() === before) return;
    this.applyHeights();
    this.changed();
  }

  isCollapsed = (id: string): boolean => this.panes.get(id)?.collapsed ?? false;

  collapse(id: string, on: boolean): void {
    const p = this.panes.get(id);
    if (!p || p.collapsed === on) return;
    // One pane has to fill the chart.
    if (on && Array.from(this.panes.values()).every((x) => x === p || x.collapsed)) return;
    p.collapsed = on;
    this.applyHeights();
    this.changed();
  }

  get maximisedPane(): string | null {
    return this.maximised;
  }

  /** Shows one pane alone; null brings the others back. */
  maximise(id: string | null): void {
    if (id !== null && !this.panes.has(id)) return;
    this.maximised = id;
    const show = Array.from(this.panes.values());
    // At least one pane must stay visible at any moment.
    for (const p of show) if (id === null || p.id === id) p.api.setVisible(true);
    for (const p of show) if (id !== null && p.id !== id) p.api.setVisible(false);
    this.applyHeights();
    this.changed();
  }

  resetHeights(): void {
    for (const p of this.panes.values()) {
      p.stretch = p.id === MAIN ? 1 : DEFAULT_STRETCH;
      p.collapsed = false;
    }
    this.applyHeights();
    this.changed();
  }

  private stateOf(p: Pane): PaneState {
    return { id: p.id, stretch: Math.round(p.stretch * 1000) / 1000, ...(p.collapsed ? { collapsed: true } : {}) };
  }

  /** Undefined while there is only the main pane. */
  snapshot(): PaneState[] | undefined {
    if (this.panes.size < 2) return undefined;
    return this.ids().map((id) => this.stateOf(this.panes.get(id) as Pane));
  }

  private visible(): Pane[] {
    return this.ids()
      .map((id) => this.panes.get(id) as Pane)
      .filter((p) => p.api.visible());
  }

  /** Turns shares and collapsed panes into heights. Call after the chart's size changed. */
  applyHeights(): void {
    const list = this.visible();
    const total = list.reduce((sum, p) => sum + p.api.getHeight(), 0);
    if (list.length < 2 || total <= 0) return;
    const fixed = list.filter((p) => p.collapsed);
    const open = list.filter((p) => !p.collapsed);
    const room = Math.max(total - fixed.length * COLLAPSED, open.length * COLLAPSED);
    const sum = open.reduce((s, p) => s + p.stretch, 0) || 1;
    for (const p of list) {
      const px = p.collapsed ? COLLAPSED : (room * p.stretch) / sum;
      if (Math.abs(p.api.getStretchFactor() - px) > 0.5) p.api.setStretchFactor(px);
    }
  }

  /** Reads the heights back after the user dragged a separator. True when something changed. */
  readHeights(): boolean {
    const list = this.visible();
    if (list.length < 2 || this.maximised) return false;
    const open = list.filter((p) => !p.collapsed || p.api.getHeight() > COLLAPSED + 12);
    const px = open.map((p) => p.api.getHeight());
    const total = px.reduce((a, b) => a + b, 0);
    const shares = open.reduce((s, p) => s + (p.collapsed ? DEFAULT_STRETCH : p.stretch), 0);
    let changed = false;
    open.forEach((p, i) => {
      const next = (px[i] / total) * shares;
      if (p.collapsed || Math.abs(next - p.stretch) / shares > 0.01) {
        p.stretch = next;
        p.collapsed = false;
        changed = true;
      }
    });
    if (changed) this.changed();
    return changed;
  }

  /** Positions of the visible panes. */
  rects(): PaneRect[] {
    const left = this.lwc.priceScale('left').width();
    const width = this.lwc.timeScale().width();
    let top = 0;
    return this.visible().map((p) => {
      const height = p.api.getHeight();
      const r = { id: p.id, top, height, left, width };
      top += height + SEPARATOR;
      return r;
    });
  }

  rect = (id: string): PaneRect | null => this.rects().find((r) => r.id === id) ?? null;

  /** The series that gives a pane its price scale. Primitives follow it. With null another feature's may step in. */
  setAnchor(id: string, series: AnySeries | null): void {
    const p = this.panes.get(id);
    for (const x of this.claims.values()) series ??= x.anchor?.(id) ?? null;
    if (!p || p.anchor === series) return;
    const prims = this.primitives.get(id) ?? [];
    for (const prim of prims) {
      p.anchor?.detachPrimitive(prim);
      series?.attachPrimitive(prim);
    }
    p.anchor = series;
  }

  anchor = (id: string): AnySeries | null => this.panes.get(id)?.anchor ?? null;

  /** Attaches a primitive to a pane for as long as wanted, also while its series come and go. */
  attachPrimitive(id: string, prim: ISeriesPrimitive<Time>): Unsub {
    const set = this.primitives.get(id) ?? new Set();
    this.primitives.set(id, set);
    set.add(prim);
    this.anchor(id)?.attachPrimitive(prim);
    return () => {
      if (!set.delete(prim)) return;
      this.anchor(id)?.detachPrimitive(prim);
    };
  }

  /** y inside the pane; null when it has no scale yet. */
  priceToY(id: string, price: number): number | null {
    return this.anchor(id)?.priceToCoordinate(price) ?? null;
  }

  yToPrice(id: string, y: number): number | null {
    return this.foreign() ? null : (this.anchor(id)?.coordinateToPrice(y) ?? null);
  }

  private changed(): void {
    this.events.emit('changed', undefined);
  }
}
