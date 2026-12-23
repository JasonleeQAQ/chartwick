import { PriceScaleMode, type IPriceScaleApi } from 'lightweight-charts';
import type { Unsub } from '../core/events';
import type { ChartController } from './controller';
import { MAIN } from './panes';
import type { ChartCellState, PaneState, ScaleMode, ScaleState } from './state';
import type { AnySeries } from './types/registry';

const MODES: Record<ScaleMode, PriceScaleMode> = {
  normal: PriceScaleMode.Normal,
  log: PriceScaleMode.Logarithmic,
  percent: PriceScaleMode.Percentage,
  indexed: PriceScaleMode.IndexedTo100,
};

type Side = 'left' | 'right';
const SECOND = '@2';

/**
 * Price scales of every pane: automatic or manual, mode, inversion and a locked price-to-bar
 * ratio. A scale is named by its pane ('main'), the second one, on the other side, by
 * `second('main')`; wherever a pane is asked for here, either name will do.
 */
export class ScaleControl {
  private states = new Map<string, ScaleState>();
  private spacing = 0;
  private place = '';
  private readonly users = new Map<string, () => Iterable<{ pane: string; series: AnySeries | null }>>();

  constructor(
    private readonly c: ChartController,
    state: ChartCellState,
  ) {
    if (state.scale) this.states.set(MAIN, state.scale);
    for (const p of state.panes ?? []) if (p.scale) this.states.set(p.id, p.scale);
    for (const [pane, s] of Object.entries(state.secondScales ?? {})) this.states.set(this.second(pane), s);
    this.apply();
    c.panes.events.on('changed', () => this.apply());
    c.events.on('range', () => {
      this.keepRatio();
      this.watchPlace();
    });
  }

  /** The axes and the panes get their sizes only when the chart is drawn: tell those that stand on the panes. */
  settle(): void {
    requestAnimationFrame(() => requestAnimationFrame(() => !this.c.gone && this.watchPlace()));
  }

  private watchPlace(): void {
    const now = [this.c.lwc.priceScale('left').width(), this.c.lwc.timeScale().width(), this.c.panes.rect(MAIN)?.height].join();
    if (now === this.place) return;
    this.place = now;
    this.c.events.emit('panes', undefined);
  }

  // --- Two scales in a pane ---------------------------------------------------

  second = (pane: string): string => pane + SECOND;
  isSecond = (scale: string): boolean => scale.endsWith(SECOND);
  paneOf = (scale: string): string => (this.isSecond(scale) ? scale.slice(0, -SECOND.length) : scale);

  side = (): Side => this.c.settings.get().scales.side;
  secondSide = (): Side => (this.side() === 'right' ? 'left' : 'right');
  /** The scale at one edge of a pane. */
  at = (pane: string, side: Side | undefined): string => (side === this.secondSide() && this.hasSecond(pane) ? this.second(pane) : pane);

  /** A feature says which of its series are on second scales. Call `apply` when that changes. */
  claimSecond(owner: string, list: () => Iterable<{ pane: string; series: AnySeries | null }>): Unsub {
    this.users.set(owner, list);
    return () => this.users.delete(owner);
  }

  private seconds(): Map<string, AnySeries | null> {
    const out = new Map<string, AnySeries | null>();
    for (const list of this.users.values()) {
      for (const { pane, series } of list()) out.set(pane, out.get(pane) ?? series);
    }
    return out;
  }

  /** Is anything on a second scale, in this pane or in any? */
  hasSecond(pane?: string): boolean {
    const all = this.seconds();
    return pane === undefined ? all.size > 0 : all.has(pane);
  }

  /** Price at a height of a pane, read off either scale. */
  priceAt(scale: string, y: number): number | null {
    if (!this.isSecond(scale)) return this.c.panes.yToPrice(scale, y);
    return this.seconds().get(this.paneOf(scale))?.coordinateToPrice(y) ?? null;
  }

  // --- State ------------------------------------------------------------------

  get(scale = MAIN): ScaleState {
    return this.states.get(scale) ?? {};
  }

  /** Null while the pane is not there. */
  api(scale = MAIN): IPriceScaleApi | null {
    const pane = this.paneOf(scale);
    if (!this.c.panes.has(pane)) return null;
    try {
      return this.c.lwc.priceScale(this.isSecond(scale) ? this.secondSide() : this.side(), this.c.panes.index(pane));
    } catch {
      return null;
    }
  }

  set(scale: string, patch: Partial<ScaleState>): void {
    const next: ScaleState = { ...this.get(scale), ...patch };
    // Percent and indexed scales follow the first visible bar, so a fixed ratio means nothing there.
    if (next.mode === 'percent' || next.mode === 'indexed') next.ratio = undefined;
    for (const k of Object.keys(next) as Array<keyof ScaleState>) {
      if (next[k] === undefined || next[k] === (k === 'auto' ? true : k === 'mode' ? 'normal' : false)) delete next[k];
    }
    this.states.set(scale, next);
    this.applyOne(scale);
    this.c.changed();
    this.c.events.emit('panes', undefined);
  }

  /** From a stored chart. */
  restoreSeconds(stored: ChartCellState['secondScales']): void {
    for (const name of Array.from(this.states.keys())) if (this.isSecond(name)) this.states.delete(name);
    for (const [pane, s] of Object.entries(stored ?? {})) this.states.set(this.second(pane), s);
    this.apply();
  }

  reset(scale: string): void {
    const { mode, invert } = this.get(scale);
    this.set(scale, { mode, invert, auto: true, ratio: undefined });
  }

  /** All scales there are, first ones first. */
  names(): string[] {
    const panes = this.c.panes.ids();
    return [...panes, ...Array.from(this.seconds().keys(), this.second).filter((s) => panes.includes(this.paneOf(s)))];
  }

  // --- Price to bar ratio -------------------------------------------------------

  /** Keeps the height of a price unit relative to the width of a bar while zooming; by default as it is now. */
  lockRatio(on: boolean, ratio?: number): void {
    if (!on) return this.set(MAIN, { ratio: undefined });
    const now = this.measure();
    if (!now) return;
    this.set(MAIN, { ratio: ratio ?? now.ratio, auto: false, mode: 'normal' });
    this.spacing = 0;
    this.keepRatio();
  }

  /** Price units per bar where both take the same number of pixels. */
  ratio = (): number | null => this.get().ratio ?? this.measure()?.ratio ?? null;

  private measure(): { ratio: number } | null {
    const r = this.api()?.getVisibleRange();
    const height = this.c.panes.rect(MAIN)?.height ?? 0;
    if (!r || height <= 0) return null;
    return { ratio: ((r.to - r.from) / height) * this.c.lwc.timeScale().options().barSpacing };
  }

  private keepRatio(): void {
    const { ratio } = this.get();
    const spacing = this.c.lwc.timeScale().options().barSpacing;
    if (!ratio || Math.abs(spacing - this.spacing) < 1e-6) return;
    const api = this.api();
    const r = api?.getVisibleRange();
    const height = this.c.panes.rect(MAIN)?.height ?? 0;
    if (!api || !r || height <= 0) return;
    this.spacing = spacing;
    const half = ((ratio / spacing) * height) / 2;
    const mid = (r.from + r.to) / 2;
    api.setVisibleRange({ from: mid - half, to: mid + half });
  }

  // --- To and from the chart -----------------------------------------------------

  apply(): void {
    const second = this.hasSecond();
    const visible = (side: Side): boolean => second || side === this.side();
    this.c.lwc.applyOptions({
      rightPriceScale: { visible: visible('right') },
      leftPriceScale: { visible: visible('left') },
    });
    for (const s of this.names()) this.applyOne(s);
    this.settle();
  }

  private applyOne(scale: string): void {
    const s = this.get(scale);
    const { marginTop, marginBottom } = this.c.settings.get().canvas;
    this.api(scale)?.applyOptions({
      autoScale: s.auto !== false,
      mode: MODES[s.mode ?? 'normal'],
      invertScale: s.invert ?? false,
      scaleMargins:
        this.paneOf(scale) === MAIN
          ? { top: marginTop / 100, bottom: marginBottom / 100 }
          : { top: 0.1, bottom: 0.08 },
    });
  }

  /** Dragging or double-clicking the axis switches the automatic scale; take note of it. */
  readBack(): void {
    for (const scale of this.names()) {
      const auto = this.api(scale)?.options().autoScale;
      if (auto === undefined || auto === (this.get(scale).auto !== false)) continue;
      const next: ScaleState = { ...this.get(scale), auto };
      if (auto) {
        delete next.auto;
        delete next.ratio;
      }
      this.states.set(scale, next);
      this.c.changed();
      this.c.events.emit('panes', undefined);
    }
  }

  snapshot(): Pick<ChartCellState, 'scale' | 'panes' | 'secondScales'> {
    const own = (name: string): ScaleState | undefined => {
      const s = this.states.get(name);
      return s && Object.keys(s).length > 0 ? s : undefined;
    };
    const panes = this.c.panes.snapshot()?.map((p): PaneState => {
      const scale = own(p.id);
      return p.id !== MAIN && scale ? { ...p, scale } : p;
    });
    const seconds = this.c.panes.ids().flatMap((id) => {
      const s = own(this.second(id));
      return s ? [[id, s] as const] : [];
    });
    return { scale: own(MAIN), panes, secondScales: seconds.length > 0 ? Object.fromEntries(seconds) : undefined };
  }
}
