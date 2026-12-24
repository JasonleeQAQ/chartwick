import { createChart, type IChartApi, type MouseEventParams, type Time } from 'lightweight-charts';
import { commands } from '../core/commands';
import { deepEqual } from '../core/equal';
import { stillLeft, type Left } from '../core/left';
import { Disposer, Emitter, type Unsub } from '../core/events';
import { formatFraction, formatPrice, guessDecimals, shortSymbol } from '../core/format';
import { perFrame } from '../core/scheduler';
import { formatDate, formatDateTime, formatTick, intervalSeconds, isIntraday, zoneOffset, type TimeStyle, type Zone } from '../core/time';
import { UndoStack } from '../core/undo';
import type { Adj, Session, SymbolInfo, Theme } from '../net/types';
import type { Values } from '../ui/options';
import { ChartData, type DataChange } from './data';
import { Legend } from './legend';
import { BarLoader, type MarketApi, type ReplayGate } from './loader';
import { MAIN, PaneManager } from './panes';
import { morePlugins, type ChartPlugin, type Hit, type HitTester, type InPicture } from './plugins';
import { PointerRouter, type PointerInfo } from './pointer';
import { ScaleControl } from './scales';
import { fitting, isSeconds, likelySeconds } from './seconds';
import { fullSettings, settingsPatch, type ChartSettings, type SettingsPatch } from './settings';
import type { ChartCellState, PaneState } from './state';
import { chartOptions, PALETTES, type Palette } from './theme';
import { calendarOf, sessionKey } from './profile/sessions';
import { TimeMap } from './timemap';
import { chartType, type AnySeries, type ChartTypeDef, type ChartTypeId, type MainSeriesHandle } from './types/registry';
import './types/basic';
import './chart.css';

export interface CrosshairInfo {
  logical: number;
  /** Display bar under the crosshair; undefined outside the data */
  index: number | undefined;
  /** Source time; also beyond the last bar */
  time: number;
  pane: string;
  price: number | null;
  /** Height inside the pane */
  y: number;
  /** Moved by this chart's own pointer, not by a synced chart */
  own: boolean;
}

export type LoadStatus = { state: 'loading' | 'ready' } | { state: 'error'; error: unknown };

export interface ChartEvents {
  bars: DataChange;
  symbol: string;
  tf: string;
  /** The symbol has no bars of the seconds `wanted`: its shortest interval is shown */
  instead: { wanted: string };
  crosshair: CrosshairInfo | null;
  /** Visible logical range */
  range: { from: number; to: number };
  settings: void;
  theme: void;
  type: void;
  info: SymbolInfo | null;
  click: PointerInfo;
  dblclick: PointerInfo;
  contextmenu: PointerInfo;
  panes: void;
  /** Another part of the stored chart could not be restored, or one is restored or removed. */
  left: void;
  /** Something changed that `snapshot()` contains. */
  state: void;
  status: LoadStatus;
  /** The bars that were asked for take a while, and have come (or failed) */
  late: boolean;
}

export interface ChartDeps {
  api: MarketApi;
  theme: Theme;
  undo?: UndoStack;
  plugins?: ChartPlugin[];
}

export interface SettingsHandle {
  get(): ChartSettings;
  /** Merges a patch; `persist: false` is for live previews. */
  update(patch: SettingsPatch): void;
  replace(s: ChartSettings): void;
}

const FIRST_VIEW = 140;

export class ChartController {
  readonly id: string;
  readonly root: HTMLElement;
  readonly lwc: IChartApi;
  readonly events = new Emitter<ChartEvents>();
  readonly data = new ChartData();
  readonly time: TimeMap;
  readonly panes: PaneManager;
  readonly scales: ScaleControl;
  readonly pointer: PointerRouter;
  readonly legend: Legend;
  readonly undo: UndoStack;
  readonly settings: SettingsHandle;
  /** The state the chart was made with; plugins take their part from it when they attach. */
  readonly initial: ChartCellState;
  info: SymbolInfo | null = null;
  theme: Theme;
  /** Set while the chart shows a time in the past as the present; see features/replay. */
  replay: ReplayGate | null = null;

  private state: ChartCellState;
  private full: ChartSettings;
  private def: ChartTypeDef;
  private main: MainSeriesHandle;
  readonly loader: BarLoader;
  private readonly plugins = new Map<string, { plugin: ChartPlugin; off: Unsub | void }>();
  private readonly hits: HitTester[] = [];
  private readonly off = new Disposer();
  private decimalsGuess = 2;
  /** How many still want it quiet: two in one frame end with their own frames. */
  private quiet = 0;
  private destroyed = false;
  private cross: CrosshairInfo | null = null;
  /** What of the stored chart is not on the screen; `snapshot()` hands it on. */
  left: readonly Left[];

  constructor(host: HTMLElement, state: ChartCellState, deps: ChartDeps) {
    this.id = state.id;
    const { left = [], ...sound } = state;
    this.left = left;
    this.state = this.initial = sound;
    this.theme = deps.theme;
    this.undo = deps.undo ?? new UndoStack();
    this.full = fullSettings(state.settings);
    this.root = document.createElement('div');
    this.root.className = 'chart-root';
    this.root.tabIndex = -1;
    host.append(this.root);
    const canvas = document.createElement('div');
    canvas.className = 'chart-canvas';
    this.root.append(canvas);

    this.root.style.setProperty('--canvas', this.full.canvas.color);
    this.lwc = createChart(canvas, {
      ...chartOptions(this.full, this.theme),
      width: Math.max(canvas.clientWidth, 50),
      height: Math.max(canvas.clientHeight, 50),
      localization: {
        timeFormatter: (t: Time) => this.formatTime(this.time.label(t as number)),
      },
    });
    this.lwc.applyOptions({ timeScale: { rightOffset: this.full.scales.rightOffset } });
    this.panes = new PaneManager(this.lwc, () => this.stale);
    this.time = new TimeMap(this.data, { scale: () => this.axisScale() }, () => intervalSeconds(this.state.tf));
    this.settings = {
      get: () => this.full,
      update: (patch) => this.replaceSettings(fullSettings(mergePatch(this.full, patch))),
      replace: (s) => this.replaceSettings(s),
    };
    this.def = chartType(state.type);
    try {
      this.main = this.def.create(this);
    } catch (error) {
      this.leave({ path: ['type'], raw: state.type, now: 'candles', error });
      this.def = chartType('candles');
      this.state = { ...this.state, type: this.def.id };
      this.main = this.def.create(this);
    }
    this.panes.setAnchor(MAIN, this.main.series);
    this.scales = this.restoreScales(sound);
    this.pointer = new PointerRouter(this, this.root);
    this.legend = new Legend(this);
    this.loader = new BarLoader(this, deps.api);
    this.applyTimeOptions();
    this.applyZone();
    this.data.sessionOf = (sec) => sessionKey(sec, calendarOf(this.info, this.zone()), isIntraday(this.state.tf) ? 'day' : 'month');
    this.data.setTransform(this.def.transform?.(this.typeOptions()) ?? null);
    this.connect(canvas);
    this.panes.restore(state.panes);
    for (const p of deps.plugins ?? []) this.useOrLeave(p);
  }

  private restoreScales(state: ChartCellState): ScaleControl {
    try {
      return new ScaleControl(this, state);
    } catch (error) {
      const { scale, secondScales, panes, ...rest } = state;
      this.leave({ path: ['scale'], raw: scale, error }, { path: ['secondScales'], raw: secondScales, error });
      return new ScaleControl(this, { ...rest, panes: panes?.map(({ scale: _, ...p }) => p) });
    }
  }

  /** What was stored stays stored though it could not be restored. */
  leave(...list: Array<Omit<Left, 'error'> & { error?: unknown }>): void {
    for (const l of list) if (l.error) console.warn(`could not restore ${l.path.join('.')}`, l.error);
    this.left = [...this.left, ...list.map((l): Left => ({ ...l, error: l.error === undefined ? undefined : String((l.error as Error).message ?? l.error) }))];
    this.events.emit('left', undefined);
  }

  /** Forgets some of what could not be restored: the next `snapshot()` is without it. */
  dropLeft(list: readonly Left[]): void {
    this.left = this.left.filter((l) => !list.includes(l));
    this.events.emit('left', undefined);
    this.changed();
  }

  /**
   * A view that was set and is not drawn yet. The library takes it with the next frame, by the numbers of the bars, whatever came
   * meanwhile; in a tab that is not looked at that frame may be hours away.
   */
  private aim: { from: number; to: number } | null = null;

  private rememberViews(): void {
    const ts = this.lwc.timeScale();
    const set = ts.setVisibleLogicalRange.bind(ts);
    ts.setVisibleLogicalRange = (r) => {
      set(r);
      const aim = (this.aim = { from: Number(r.from), to: Number(r.to) });
      requestAnimationFrame(() => this.aim === aim && (this.aim = null));
    };
  }

  /** The numbers of the bars in view, or of those that are with the next frame. */
  private inView(): { from: number; to: number } | null {
    return this.aim ?? this.lwc.timeScale().getVisibleLogicalRange();
  }

  private connect(canvas: HTMLElement): void {
    this.rememberViews();
    this.data.events.on('change', (c) => this.onData(c));
    this.off.add(
      this.panes.events.on('changed', () => {
        this.events.emit('panes', undefined);
        this.changed();
      }),
    );
    const onRange = perFrame(() => {
      const r = this.lwc.timeScale().getVisibleLogicalRange();
      if (!r || this.destroyed) return;
      this.main.onRange?.();
      if (this.lockedTime !== null) this.pinCrosshair(this.cross?.pane ?? MAIN, this.cross?.price ?? this.lockedClose());
      this.events.emit('range', { from: r.from, to: r.to });
      if (!this.quiet) this.changed();
    });
    this.lwc.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    this.off.add(() => onRange.cancel());
    const onMove = (p: MouseEventParams<Time>): void => this.onCrosshair(p);
    this.lwc.subscribeCrosshairMove(onMove);

    const resize = new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = canvas;
      if (w <= 0 || h <= 0) return;
      this.lwc.resize(w, h);
      this.pointer.invalidate();
      this.panes.applyHeights();
      this.events.emit('panes', undefined);
      this.scales.settle();
    });
    resize.observe(canvas);
    this.off.add(() => resize.disconnect());
    // Lightweight Charts moves pane separators and price scales by itself; what it did is read back here.
    // It learns of a double click from the mouse event, which follows the pointer's.
    // Only what was held in the chart can have moved a separator: a click in a menu that adds a pane would else be taken for it.
    let held = false;
    this.off.listen(window, 'pointerdown', (e) => (held = canvas.contains(e.target as Node)), { capture: true });
    this.off.listen(window, 'pointerup', () => {
      const mine = held;
      held = false;
      setTimeout(() => {
        if (this.destroyed) return;
        const was = this.panes.snapshot();
        if (mine && this.panes.readHeights()) {
          this.events.emit('panes', undefined);
          this.panes.events.emit('sized', was);
        }
        this.scales.readBack();
      });
    });
    this.events.on('dblclick', (p) => this.onDblClick(p));
  }

  // --- Symbol, interval, type -------------------------------------------------

  get symbol(): string {
    return this.state.symbol;
  }

  get tf(): string {
    return this.state.tf;
  }

  get type(): ChartTypeId {
    return this.def.id;
  }

  get session(): Session | undefined {
    return this.state.session;
  }

  get adj(): Adj | undefined {
    return this.state.adj;
  }

  typeDef = (): ChartTypeDef => this.def;
  mainSeries = (): AnySeries => this.main.series;

  /** Loads the first bars; call once after creating. */
  start(): Promise<void> {
    const { range, barSpacing } = this.state;
    if (barSpacing) this.lwc.applyOptions({ timeScale: { barSpacing } });
    return this.loader.load({ range, keepSpacing: Boolean(barSpacing) });
  }

  setSymbol(symbol: string): Promise<void> {
    return this.switchTo({ symbol });
  }

  setTF(tf: string): Promise<void> {
    return this.switchTo({ tf });
  }

  setSession(session: Session | undefined): Promise<void> {
    return this.switchTo({ session });
  }

  /** Away from the newest bar, another interval shows the same time, unless `latest` is asked for. */
  switchTo(next: { symbol?: string; tf?: string; secondsTf?: string; session?: Session; adj?: Adj }, { latest = false } = {}): Promise<void> {
    const prev = this.state;
    const state = { ...prev, ...next };
    if (next.tf !== undefined) state.secondsTf = next.secondsTf;
    if (next.tf !== undefined || state.symbol !== prev.symbol) {
      const { tf, kept } = fitting(state.secondsTf ?? state.tf, this.hasSeconds(state.symbol));
      state.tf = tf;
      state.secondsTf = kept;
    }
    if (!state.secondsTf) delete state.secondsTf;
    // Before the way out: who asks for seconds of a share at 1m sees nothing change otherwise.
    const missing = state.secondsTf !== undefined && state.secondsTf !== prev.secondsTf && !next.secondsTf ? state.secondsTf : undefined;
    if (missing) queueMicrotask(() => this.state.secondsTf === missing && this.events.emit('instead', { wanted: missing }));
    if (state.symbol === prev.symbol && state.tf === prev.tf && state.session === prev.session && state.adj === prev.adj) {
      this.state = state;
      return latest && this.data.hasNewer ? this.loader.load({}) : Promise.resolve();
    }
    delete state.range;
    const view = latest || state.symbol !== prev.symbol || !this.full.scales.keepTime || this.atLatest ? null : this.visibleTimeRange();
    this.state = state;
    if (state.symbol !== prev.symbol) {
      this.info = null;
      this.lockedTime = null;
      this.scales.reset(MAIN);
      this.events.emit('symbol', state.symbol);
    }
    if (state.tf !== prev.tf) this.events.emit('tf', state.tf);
    this.applyTimeOptions();
    // Daily bars are dated by their exchange, shorter ones by the chosen zone.
    this.applyZone();
    this.changed();
    return this.loader.load(view ? { at: (view.from + view.to) / 2 } : {});
  }

  private hasSeconds(symbol: string): boolean {
    return (this.info?.symbol === symbol ? this.info.hasSeconds : undefined) ?? likelySeconds(symbol);
  }

  /** The server has no bars of these seconds: the chart goes on with the shortest it has. False when it asked for no seconds. */
  settleFor(shortest: string): boolean {
    const { tf } = this.state;
    if (!isSeconds(tf) || isSeconds(shortest)) return false;
    this.state = { ...this.state, tf: shortest, secondsTf: tf };
    this.events.emit('tf', shortest);
    this.applyTimeOptions();
    this.applyZone();
    this.changed();
    this.events.emit('instead', { wanted: tf });
    return true;
  }

  /** The server's own names for what was asked for ('spy' → 'US:SPY'). */
  adopt(symbol: string, tf: string): void {
    const prev = this.state;
    if (!symbol || (symbol === prev.symbol && tf === prev.tf)) return;
    this.state = { ...prev, symbol, tf };
    if (symbol !== prev.symbol) this.events.emit('symbol', symbol);
    if (tf !== prev.tf) this.events.emit('tf', tf);
    this.applyZone();
    this.changed();
  }

  /** Is the last bar of a replay not complete yet? */
  get replayOpen(): boolean {
    const last = this.data.allSourceBars().at(-1);
    return this.replay?.open !== undefined && this.replay.open === last?.time;
  }

  /** The bars on the chart are still those of the symbol before. */
  get stale(): boolean {
    // Panes and scales ask before there is a loader.
    return (this.loader as BarLoader | undefined)?.stale ?? false;
  }

  /** The bars on the chart are not yet those of its symbol and interval. */
  get loading(): boolean {
    return this.loader.busy;
  }

  /** The bars are there, but the time that was asked for is not in sight yet. */
  get moving(): boolean {
    return this.loader.moving;
  }

  /** The bars that were asked for take a while; until then there are none, or those of the interval before. */
  get late(): boolean {
    return this.loader.late;
  }

  /** The newest price on the chart, as long as it is one of its symbol. */
  get lastClose(): number | undefined {
    return this.stale ? undefined : this.data.last?.close;
  }

  /** Takes the bars away until others come. The scale keeps its width: nothing moves. */
  blank(): void {
    const width = (side: 'left' | 'right'): number => this.lwc.priceScale(side).width();
    this.lwc.applyOptions({ leftPriceScale: { minimumWidth: width('left') }, rightPriceScale: { minimumWidth: width('right') } });
    this.quietly(() => this.data.setAll([], { more: false }));
    const off = this.events.on('late', (on) => {
      if (on) return;
      off();
      this.scales.applyRoom();
    });
  }

  reload = (keepSpacing = false): Promise<void> => this.loader.load({ keepSpacing });

  /** `options` are merged into what this type had before. */
  setType(id: ChartTypeId, options?: Values): void {
    const def = chartType(id);
    if (options) {
      const all = { ...this.state.typeOptions, [def.id]: { ...this.state.typeOptions?.[def.id], ...options } };
      this.state = { ...this.state, typeOptions: all };
    }
    if (def === this.def && !options) return;
    const view = this.view();
    const same = def === this.def;
    const spacing = this.lwc.timeScale().options().barSpacing;
    this.state = { ...this.state, type: def.id };
    if (!same) {
      const old = this.main;
      this.def = def;
      this.main = def.create(this);
      this.panes.setAnchor(MAIN, this.main.series);
      old.destroy();
      this.main.series.setSeriesOrder(0);
    }
    this.quietly(() => {
      const rebuilt = this.data.setTransform(def.transform?.(this.typeOptions()) ?? null);
      if (!rebuilt && !same) this.main.setData();
      if (same) this.main.restyle();
    });
    this.setView(view);
    if (!same) this.fitSpacing(def.readable, spacing);
    this.events.emit('type', undefined);
    this.changed();
  }

  /** Zoom from before a type that needs wide bars */
  private spacingBefore: number | null = null;

  private fitSpacing(readable: number | undefined, now: number): void {
    const ts = this.lwc.timeScale();
    const r = this.inView();
    const want = readable ? (now < readable / 1.7 ? readable : null) : this.spacingBefore;
    this.spacingBefore = readable && want ? now : null;
    if (!r || !want) return;
    // The empty space on the right counts in bars: it must not fill the screen with wide ones.
    const end = this.data.length - 1;
    const to = r.to < end ? r.to : end + (readable ? 1 : this.full.scales.rightOffset);
    ts.setVisibleLogicalRange({ from: to - ts.width() / want, to });
  }

  typeOptions(): Values {
    return { ...this.def.defaults, ...this.state.typeOptions?.[this.def.id] };
  }

  // --- Data -------------------------------------------------------------------

  /** Bars there were with the last change */
  private count = 0;

  private onData(change: DataChange): void {
    const guess = this.data.last;
    if (guess && change.reason !== 'live') this.decimalsGuess = guessDecimals(guess.close);
    const ts = this.lwc.timeScale();
    const more = this.data.length - this.count;
    const last = this.count - 1;
    this.count = this.data.length;
    if (change.reason === 'older') {
      const r = this.inView();
      this.quietly(() => {
        this.main.setData();
        if (r) ts.setVisibleLogicalRange({ from: r.from + change.prepended, to: r.to + change.prepended });
      });
    } else if (change.reason === 'live' || change.reason === 'newer' || change.reason === 'replay') {
      this.main.update(change.from);
      // As the library does with a view that is drawn: with the newest bar in sight it goes along.
      const { aim } = this;
      if (aim && (more < 0 || (more > 0 && aim.from <= last && aim.to >= last))) ts.setVisibleLogicalRange({ from: aim.from + more, to: aim.to + more });
    } else {
      if (change.reason === 'load') this.aim = null;
      this.main.setData();
    }
    this.events.emit('bars', change);
  }

  /** Range bars and boxes are counted in ticks. The view stays where it was. */
  private syncTick(): void {
    const view = this.view();
    this.quietly(() => this.data.setTickSize(this.tick(), this.info?.kind === 'future'));
    if (this.def.transform) this.setView(view);
  }

  /** Called by the loader when the symbol's facts arrive. */
  setInfo(info: SymbolInfo | null): void {
    this.info = info;
    this.syncTick();
    this.applyZone();
    this.main.restyle();
    this.events.emit('info', info);
  }

  /** Default view after loading: the latest bars. */
  showLatest(): void {
    if (this.data.length > 0) this.lwc.timeScale().setVisibleLogicalRange(this.homeRange());
  }

  /** Narrow charts show fewer bars, so that candles keep a body. */
  private homeRange(): { from: number; to: number } {
    const n = this.data.length;
    const width = this.lwc.timeScale().width();
    const count = Math.max(50, Math.min(FIRST_VIEW, Math.round(width / 6)));
    return { from: n - Math.min(n, count), to: n - 1 + this.full.scales.rightOffset * (count / FIRST_VIEW) };
  }

  /** Did the user scroll, zoom or stretch a scale since the default view? */
  get moved(): boolean {
    const r = this.inView();
    if (!r || this.data.length === 0) return false;
    const home = this.homeRange();
    const zoom = (r.to - r.from) / (home.to - home.from);
    return this.data.hasNewer || Math.abs(r.to - home.to) > 1 || Math.abs(zoom - 1) > 0.02 || this.scalesMoved;
  }

  get scalesMoved(): boolean {
    return this.scales.names().some((id) => this.scales.get(id).auto === false);
  }

  /** Back to the latest bar, normal zoom and automatic scales. */
  async resetView(): Promise<void> {
    if (this.data.hasNewer) await this.loader.load({});
    this.showLatest();
    this.resetScales();
  }

  resetScales(): void {
    for (const id of this.scales.names()) this.scales.set(id, { auto: true, ratio: undefined });
  }

  goTo = (sec: number): Promise<void> => this.loader.goTo(sec);
  goToFirst = (): Promise<void> => this.loader.goToFirst();
  /** Has the bars back to a time loaded, without moving the view; false when they did not come */
  reach = (sec: number): Promise<boolean> => this.loader.reach(sec);
  /** Those who count from a bar name its time here, so that a chart that lets old bars go keeps it. */
  readonly holds = new Set<() => Iterable<number>>();
  held = (): number[] => [...this.holds].flatMap((f) => [...f()]);
  /** `gap`: also shows the empty part before the history, as another chart does. */
  setVisibleTimeRange = (from: number, to: number, gap = false): Promise<void> => this.loader.showRange(from, to, gap);

  /** Visible source times, or null without bars. */
  visibleTimeRange(): { from: number; to: number } | null {
    const r = this.inView();
    const from = r && this.time.logicalToTime(r.from);
    const to = r && this.time.logicalToTime(r.to);
    return from === null || to === null ? null : { from, to };
  }

  /** Indices of the display bars on screen. */
  visibleBars(): { from: number; to: number } {
    const r = this.lwc.timeScale().getVisibleLogicalRange();
    const n = this.data.length;
    if (!r) return { from: 0, to: n - 1 };
    return { from: Math.max(0, Math.floor(r.from)), to: Math.min(n - 1, Math.ceil(r.to)) };
  }

  get atLatest(): boolean {
    const r = this.inView();
    return !this.data.hasNewer && (!r || r.to >= this.data.length - 1.5);
  }

  /** The view as times, to restore it after the bars were built anew. */
  view(): { right: number; bars: number } | null {
    const r = this.inView();
    const to = r && this.time.logicalToTime(r.to);
    return r && to !== null ? { right: to, bars: r.to - r.from } : null;
  }

  setView(v: { right: number; bars: number } | null): void {
    const to = v && this.time.timeToLogical(v.right);
    if (v && to !== null) this.lwc.timeScale().setVisibleLogicalRange({ from: to - v.bars, to });
  }

  private axisScale(): { x0: number; spacing: number } | null {
    const ts = this.lwc.timeScale();
    const x0 = ts.logicalToCoordinate(0 as never);
    const x1 = ts.logicalToCoordinate(1 as never);
    return x0 === null || x1 === null || x0 === x1 ? null : { x0, spacing: x1 - x0 };
  }

  /** Colour scripts give display bar i in place of its own; the indicators set it and then call `recolor`. */
  barColor: ((i: number) => string | undefined) | null = null;

  recolor(from = 0): void {
    if (this.data.length === 0) return;
    if (from <= 0) this.quietly(() => this.main.setData());
    else this.main.update(from);
  }

  // --- Settings and look --------------------------------------------------------

  palette = (): Palette => PALETTES[this.theme];

  /** Options every main series starts from. */
  seriesOptions(): Record<string, unknown> {
    const { scales } = this.full;
    return {
      priceScaleId: scales.side,
      lastValueVisible: scales.lastPrice,
      priceLineVisible: scales.priceLine,
      title: scales.symbolName ? shortSymbol(this.state.symbol) : '',
      priceFormat: {
        type: 'custom',
        minMove: this.tick(),
        formatter: (p: number) => this.formatPrice(p),
      },
    };
  }

  setTheme(theme: Theme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    this.lwc.applyOptions(chartOptions(this.full, theme, this.lockedTime !== null));
    this.main.restyle();
    this.events.emit('theme', undefined);
  }

  private replaceSettings(next: ChartSettings): void {
    if (deepEqual(next, this.full)) return;
    const prev = this.full;
    this.full = next;
    const patch = settingsPatch(next);
    this.state = { ...this.state, settings: patch };
    if (!patch) delete this.state.settings;
    this.root.style.setProperty('--canvas', next.canvas.color);
    this.lwc.applyOptions(chartOptions(next, this.theme, this.lockedTime !== null));
    if (prev.scales.rightOffset !== next.scales.rightOffset) this.applyRightOffset();
    if (prev.symbol.timezone !== next.symbol.timezone) this.applyZone();
    if (prev.symbol.precision !== next.symbol.precision) this.syncTick();
    if (prev.scales.side !== next.scales.side || !deepEqual(prev.canvas, next.canvas)) this.scales.apply();
    this.main.restyle();
    this.events.emit('settings', undefined);
    this.changed();
  }

  /** Seen at once at the newest bar; elsewhere the chart stays where it is. */
  private applyRightOffset(): void {
    const ts = this.lwc.timeScale();
    const view = this.atLatest ? null : this.inView();
    this.lwc.applyOptions({ timeScale: { rightOffset: this.full.scales.rightOffset } });
    if (view) ts.setVisibleLogicalRange(view);
  }

  private applyTimeOptions(): void {
    const intraday = isIntraday(this.state.tf);
    this.lwc.applyOptions({
      timeScale: {
        timeVisible: intraday,
        secondsVisible: this.state.tf.endsWith('s'),
        // Axis times already are wall-clock times of the chosen zone.
        tickMarkFormatter: (t: Time, kind: number) =>
          formatTick(t as number, kind, { zone: 'UTC', hour12: this.full.scales.hour12 }),
      },
    });
  }

  /** Zone of the axis: daily and longer bars are dated by their exchange. */
  zone(): Zone {
    const own = this.info?.timezone ?? guessZone(this.state.symbol);
    const want = this.full.symbol.timezone;
    return want === 'exchange' || !isIntraday(this.state.tf) ? own : want;
  }

  timeStyle(): TimeStyle {
    return { zone: this.zone(), date: this.full.scales.date, hour12: this.full.scales.hour12, weekday: this.full.scales.weekday };
  }

  /** Time of a bar as the chart writes it. */
  formatTime(sec: number): string {
    const style = this.timeStyle();
    return isIntraday(this.state.tf)
      ? formatDateTime(sec, style, this.state.tf.endsWith('s'))
      : formatDate(sec, style);
  }

  private zoneKey = '';
  applyZone(): void {
    const zone = this.zone();
    if (zone === this.zoneKey) return;
    this.zoneKey = zone;
    const view = this.view();
    this.quietly(() => this.data.setShift((sec) => zoneOffset(zone, sec)));
    this.setView(view);
  }

  // --- Prices -------------------------------------------------------------------

  /** 32 for prices written in 1/32, 0 for decimal ones */
  private parts(): number {
    const { precision } = this.full.symbol;
    return precision < -1 ? -precision : 0;
  }

  decimals(): number {
    const { precision } = this.full.symbol;
    return precision >= 0 ? precision : this.parts() ? Math.log2(this.parts()) : (this.info?.decimals ?? this.decimalsGuess);
  }

  tick(): number {
    const own = 10 ** -this.decimals();
    return this.full.symbol.precision >= 0 ? own : this.parts() ? 1 / this.parts() : (this.info?.tick || own);
  }

  formatPrice = (p: number): string => (this.parts() ? formatFraction(p, this.parts()) : formatPrice(p, this.decimals()));

  roundToTick(p: number): number {
    const tick = this.tick();
    return Number((Math.round(p / tick) * tick).toFixed(Math.max(this.decimals(), 0)));
  }

  // --- Crosshair ----------------------------------------------------------------

  get crosshair(): CrosshairInfo | null {
    return this.stale ? null : this.cross;
  }

  /** While set, the vertical line stays at this source time and the pointer moves only the horizontal one. */
  lockedTime: number | null = null;

  lockCrosshair(time: number | null): void {
    this.lockedTime = time;
    this.lwc.applyOptions(chartOptions(this.full, this.theme, time !== null));
    if (time === null) this.syncCrosshair(null);
    else this.pinCrosshair(MAIN, this.lockedClose());
    this.events.emit('settings', undefined);
  }

  private lockedClose(): number | null {
    return this.lockedTime === null ? null : (this.data.bars[this.data.indexAt(this.lockedTime)]?.close ?? null);
  }

  private pinCrosshair(pane: string, price: number | null): boolean {
    const i = this.lockedTime === null ? -1 : this.data.indexAt(this.lockedTime);
    return this.placeCrosshair(i, pane, price, true);
  }

  /** Lightweight Charts tells nobody about a crosshair that code has set, so this does. */
  private placeCrosshair(index: number, pane: string, price: number | null, own: boolean): boolean {
    const series = this.panes.anchor(pane);
    if (!series || price === null || index < 0 || index >= this.data.length) return false;
    // Lightweight Charts would put a bar that is out of view at the edge.
    const r = this.lwc.timeScale().getVisibleLogicalRange();
    if (!r || (index >= Math.floor(r.from) && index <= Math.ceil(r.to))) {
      this.lwc.setCrosshairPosition(price, this.data.axis[index] as Time, series);
    } else if (own) this.lwc.clearCrosshairPosition();
    else return false;
    const y = this.panes.priceToY(pane, price) ?? 0;
    this.cross = { logical: index, index, time: this.data.bars[index].srcFrom, pane, price, y, own };
    this.events.emit('crosshair', this.cross);
    return true;
  }

  private onCrosshair(p: MouseEventParams<Time>): void {
    const pane = this.panes.idAt(p.paneIndex ?? 0) ?? MAIN;
    if (this.lockedTime !== null) {
      // The line stays also when the pointer leaves the chart.
      const price = p.point ? this.panes.yToPrice(pane, p.point.y) : null;
      if (price !== null ? this.pinCrosshair(pane, price) : this.pinCrosshair(MAIN, this.lockedClose())) return;
    }
    if (p.logical === undefined || !p.point || this.stale) {
      if (!this.cross) return;
      this.cross = null;
    } else {
      const index = p.logical >= 0 && p.logical < this.data.length ? p.logical : undefined;
      this.cross = {
        logical: p.logical,
        index,
        time: index !== undefined ? this.data.bars[index].srcFrom : (this.time.logicalToTime(p.logical) ?? 0),
        pane,
        price: this.panes.yToPrice(pane, p.point.y),
        y: p.point.y,
        // Without a source event the chart moved under a crosshair that is there already, maybe another chart's.
        own: p.sourceEvent ? true : (this.cross?.own ?? true),
      };
    }
    this.events.emit('crosshair', this.cross);
  }

  /** Shows the crosshair where another chart has it. */
  syncCrosshair(at: { time: number; price: number | null } | null): void {
    if (this.lockedTime !== null) return;
    const i = at ? Math.min(this.data.indexAt(at.time), this.data.length - 1) : -1;
    if (at && !this.stale && this.placeCrosshair(i, MAIN, at.price ?? this.data.bars[i]?.close ?? null, false)) return;
    this.lwc.clearCrosshairPosition();
    if (!this.cross) return;
    this.cross = null;
    this.events.emit('crosshair', null);
  }

  // --- Plugins and hit tests ------------------------------------------------------

  use(plugin: ChartPlugin): Unsub {
    if (this.plugins.has(plugin.id)) throw new Error(`plugin "${plugin.id}" is already attached`);
    const entry = { plugin, off: undefined as Unsub | void };
    this.plugins.set(plugin.id, entry);
    entry.off = plugin.attach(this);
    return () => {
      if (this.plugins.get(plugin.id) !== entry) return;
      this.plugins.delete(plugin.id);
      entry.off?.();
    };
  }

  /** As `use`, but a plugin that fails leaves the chart without it, not the page without a chart. */
  useOrLeave(plugin: ChartPlugin): void {
    try {
      this.use(plugin);
    } catch (error) {
      this.plugins.delete(plugin.id);
      this.leave({ path: ['plugin', plugin.id], raw: undefined, error });
    }
  }

  plugin<T extends ChartPlugin>(id: string): T | undefined {
    return this.plugins.get(id)?.plugin as T | undefined;
  }

  inPicture = (): InPicture[] => Array.from(this.plugins.values(), ({ plugin }) => plugin.picture?.() ?? {});

  addHitTester(t: HitTester): Unsub {
    this.hits.push(t);
    this.hits.sort((a, b) => a.order - b.order);
    return () => {
      const i = this.hits.indexOf(t);
      if (i >= 0) this.hits.splice(i, 1);
    };
  }

  hitTest(p: PointerInfo): Hit | null {
    if (p.area !== 'pane') return null;
    for (const t of this.hits) {
      const hit = t.test(p);
      if (hit) return hit;
    }
    return null;
  }

  private onDblClick(p: PointerInfo): void {
    if (p.area !== 'pane' || this.hitTest(p) || this.panes.ids().length < 2) return;
    if (p.ctrl) commands.run('pane.collapse', { chart: this, pane: p.pane });
    else this.panes.maximise(this.panes.maximisedPane ? null : p.pane);
  }

  // --- State ----------------------------------------------------------------------

  get gone(): boolean {
    return this.destroyed;
  }

  /** Tells the layout that there is something new to store. */
  changed(): void {
    if (!this.destroyed) this.events.emit('state', undefined);
  }

  snapshot(): ChartCellState {
    const out: ChartCellState = { ...this.state, ...this.scales.snapshot() };
    for (const { plugin } of this.plugins.values()) Object.assign(out, plugin.snapshot?.());
    // Their panes are not made yet, and must not lose their heights by that.
    if (morePlugins.expected || this.left.some((l) => l.path[0] === 'plugin')) Object.assign(out, { panes: this.initial.panes, secondScales: this.initial.secondScales });
    const spacing = this.lwc.timeScale().options().barSpacing;
    if (this.data.length > 0) {
      out.barSpacing = Math.round(spacing * 100) / 100;
      const range = this.atLatest ? null : this.visibleTimeRange();
      if (range) out.range = range;
      else delete out.range;
    }
    this.left = stillLeft(out, this.left);
    if (this.left.length === 0) return out;
    out.left = this.left.slice();
    out.panes = this.withPanesOfLeft(out.panes);
    return out;
  }

  /** An indicator that waits to be restored finds its pane where it was. */
  private withPanesOfLeft(panes: PaneState[] | undefined): PaneState[] | undefined {
    const keys = this.left.flatMap((l) => (l.at === undefined ? [] : String((l.raw as { key?: unknown } | null)?.key)));
    const list = panes?.slice() ?? [];
    this.initial.panes?.forEach((p, i) => {
      if (keys.includes(p.id.slice(4)) && !list.some((q) => q.id === p.id)) list.splice(i, 0, p);
    });
    return list.length > 0 ? list : undefined;
  }

  /** Runs fn without reporting the range changes it causes as the user's. */
  quietly(fn: () => void): void {
    this.quiet++;
    try {
      fn();
    } finally {
      requestAnimationFrame(() => this.quiet--);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.loader.destroy();
    for (const { off } of Array.from(this.plugins.values()).reverse()) off?.();
    this.plugins.clear();
    this.legend.destroy();
    this.pointer.destroy();
    this.off.dispose();
    this.events.clear();
    this.data.events.clear();
    this.lwc.remove();
    this.root.remove();
  }
}

const mergePatch = (full: ChartSettings, patch: SettingsPatch): SettingsPatch => {
  const out: Record<string, unknown> = { ...full };
  for (const [k, v] of Object.entries(patch)) out[k] = { ...(out[k] as object), ...v };
  return out as SettingsPatch;
};

/** Until the server has told: New York for US listings and indices, UTC for the rest. */
function guessZone(symbol: string): Zone {
  return /^(US|TVC|NASDAQ|NYSE|AMEX|CBOE|SP|DJ):/.test(symbol) ? 'America/New_York' : 'UTC';
}
