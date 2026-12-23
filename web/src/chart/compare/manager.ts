import { deepEqual } from '../../core/equal';
import { Disposer, Emitter, type Unsub } from '../../core/events';
import { formatPct, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { perFrame } from '../../core/scheduler';
import { intervalSeconds } from '../../core/time';
import { commands } from '../../core/commands';
import type { ChartController } from '../controller';
import type { LegendAction, LegendValue } from '../legend';
import type { MarketApi } from '../loader';
import { MAIN } from '../panes';
import { HIT, type ChartPlugin } from '../plugins';
import type { ChartCellState, CompareScale, CompareState, ScaleMode } from '../state';
import { MOST_COMPARES } from '../vet';
import { CompareFeed } from './feed';
import './messages';
import { CompareView } from './view';

const COLORS = ['#ff9800', '#9c27b0', '#00bcd4', '#e91e63', '#4caf50', '#3f51b5', '#cddc39', '#795548', '#f44336', '#009688'];
export const COMPARE_DEFAULTS = {
  type: 'line',
  source: 'close',
  color: COLORS[0],
  width: 2,
  up: '#26a69a',
  down: '#ef5350',
  visible: true,
  pane: MAIN,
  scale: 'same',
  axis: '',
  only: {},
} as const satisfies Partial<CompareState>;

export type FullCompare = Required<CompareState>;
const full = (s: CompareState): FullCompare => ({ ...COMPARE_DEFAULTS, ...s });

/** Only what is not a default is stored. */
export function sparse(s: CompareState): CompareState {
  const kept = Object.entries(s).filter(([k, v]) => v !== undefined && !deepEqual(v, (COMPARE_DEFAULTS as Record<string, unknown>)[k]));
  return { ...Object.fromEntries(kept), key: s.key, symbol: s.symbol };
}

export function shownOn(s: CompareState, tf: string): boolean {
  const sec = intervalSeconds(tf);
  return sec >= (s.only?.from ?? 0) && sec <= (s.only?.to ?? Infinity);
}

interface Entry {
  state: FullCompare;
  feed: CompareFeed;
  view: CompareView;
  row: { refresh(): void; remove: Unsub };
}

export interface AddCompare {
  /** 'same': percent scale shared with the chart, 'second': a scale of its own, 'pane': below the chart */
  where?: 'same' | 'second' | 'pane';
}

/** Symbols compared with the chart's: their bars, series, legend rows and scales. */
export class ComparePlugin implements ChartPlugin {
  readonly id = 'compare';
  readonly events = new Emitter<{ changed: void }>();
  private c!: ChartController;
  private entries: Entry[] = [];
  private modeBefore: ScaleMode | undefined;
  private readonly off = new Disposer();

  constructor(private readonly api: MarketApi) {}

  attach(c: ChartController): Unsub {
    this.c = c;
    const live = new Set<Entry>();
    const redraw = perFrame(() => {
      for (const e of live) if (this.entries.includes(e)) e.view.tail(c.data.length - 2);
      live.clear();
      c.legend.refresh();
      this.events.emit('changed', undefined);
    });
    this.redrawLive = (e) => {
      live.add(e);
      redraw();
    };
    this.off.add(
      () => redraw.cancel(),
      c.panes.claim('compare', {
        panes: () => this.entries.map((e) => e.state.pane),
        anchor: (pane) => this.entries.find((e) => e.state.pane === pane && e.state.scale === 'same')?.view.series ?? this.entries.find((e) => e.state.pane === pane)?.view.series ?? null,
      }),
      c.scales.claimSecond('compare', () =>
        this.entries
          .filter((e) => (e.state.scale === 'second' || (e.state.scale === 'none' && e.state.axis)) && e.state.visible)
          .map((e) => ({ pane: e.state.pane, series: e.view.series, axis: e.state.scale === 'none' ? e.state.axis : '', name: shortSymbol(e.state.symbol) })),
      ),
      this.api.onBar((m) => this.entries.forEach((e) => e.feed.onBar(m))),
      this.api.onResumed(() => this.span((from, to) => this.entries.forEach((e) => void e.feed.extend(Math.max(from, e.feed.bars.last?.time ?? 0), to)))),
      c.events.on('bars', (ch) => {
        for (const e of this.entries) e.view.follow(ch);
        if (ch.reason === 'load' || ch.reason === 'older' || ch.reason === 'newer') this.span((from, to) => this.entries.forEach((e) => e.feed.cover(from, to)));
      }),
      c.events.on('tf', () => this.restyle()),
      c.events.on('info', () => {
        for (const e of this.entries) {
          e.feed.setZones();
          e.view.setData();
        }
      }),
      c.events.on('settings', () => this.restyle()),
      c.events.on('theme', () => this.restyle()),
      c.addHitTester({
        order: HIT.indicator + 1,
        test: (p) => {
          const e = [...this.entries].reverse().find((x) => x.state.pane === p.pane && x.view.hit(p));
          return e ? { target: 'compare', ids: [e.state.key], title: shortSymbol(e.state.symbol), cursor: 'pointer', open: 'compare.settings' } : null;
        },
      }),
    );
    this.modeBefore = c.initial.scaleBefore;
    this.apply(c.initial.compares ?? []);
    return () => {
      for (const e of this.entries) this.drop(e);
      this.entries = [];
      this.off.dispose();
      this.events.clear();
    };
  }

  snapshot(): Partial<ChartCellState> {
    return { compares: this.entries.length > 0 ? this.list().map(sparse) : undefined, scaleBefore: this.modeBefore };
  }

  private redrawLive: (e: Entry) => void = () => undefined;

  /** The time the chart's bars take up; open-ended while it shows the latest. */
  private span(fn: (from: number, to: number | undefined) => void): void {
    const src = this.c.data.allSourceBars();
    if (src.length > 0) fn(src[0].time, this.c.data.hasNewer ? src[src.length - 1].time : undefined);
  }

  // --- Reading ------------------------------------------------------------------

  list = (): FullCompare[] => this.entries.map((e) => e.state);
  get = (key: string): FullCompare | undefined => this.find(key)?.state;
  private find = (key: string): Entry | undefined => this.entries.find((e) => e.state.key === key);
  title = (key: string): string => shortSymbol(this.get(key)?.symbol ?? '');
  view = (key: string): CompareView | undefined => this.find(key)?.view;
  lastPrice = (key: string): number | undefined => this.find(key)?.view.last()?.close;

  // --- Changing -------------------------------------------------------------------

  /** Adds a symbol; null when there are too many. */
  add(symbol: string, { where = 'same' }: AddCompare = {}, look: Partial<CompareState> = {}): string | null {
    if (this.entries.length >= MOST_COMPARES) return null;
    const keys = new Set(this.entries.map((e) => e.state.key));
    let n = 1;
    while (keys.has(`c${n}`)) n++;
    const key = `c${n}`;
    const used = new Set(this.entries.map((e) => e.state.color));
    const color = COLORS.find((x) => !used.has(x)) ?? COLORS[0];
    const scale: CompareScale = where === 'second' ? 'second' : 'same';
    this.edit(t('cmp.add'), (l) => [...l, { color, ...look, key, symbol, scale, pane: where === 'pane' ? `cmp:${key}` : MAIN }]);
    return key;
  }

  /** Changes the list as one step that can be undone; the scale's mode goes with it. */
  edit(label: string, fn: (list: CompareState[]) => CompareState[]): void {
    const { c } = this;
    const take = (): { list: CompareState[]; mode?: ScaleMode; before?: ScaleMode } => ({ list: this.list(), mode: c.scales.get().mode, before: this.modeBefore });
    const before = take();
    const next = fn(before.list);
    if (deepEqual(before.list, next.map(full))) return;
    this.apply(next);
    this.switchMode();
    const after = take();
    const go = (s: typeof before) => (): void => {
      this.apply(s.list);
      this.modeBefore = s.before;
      if (c.scales.get().mode !== s.mode) c.scales.set(MAIN, { mode: s.mode });
      c.changed();
    };
    c.undo.push({ label, undo: go(before), redo: go(after) });
    c.changed();
  }

  /** One key: changed fields. Several: the same for each. */
  patch(keys: readonly string[], patch: Partial<CompareState>, label: string): void {
    this.edit(label, (l) => l.map((s) => (keys.includes(s.key) ? { ...s, ...patch } : s)));
  }

  remove(keys: readonly string[]): void {
    this.edit(t('cmp.remove'), (l) => l.filter((s) => !keys.includes(s.key)));
  }

  /** Prices of two symbols fit one axis only as percentages; when the last one is gone the old mode returns. */
  private switchMode(): void {
    const { scales } = this.c;
    const shared = this.entries.some((e) => e.state.pane === MAIN && e.state.scale === 'same');
    const mode = scales.get().mode ?? 'normal';
    if (shared && this.modeBefore === undefined) {
      this.modeBefore = mode;
      if (mode !== 'percent' && mode !== 'indexed') scales.set(MAIN, { mode: 'percent' });
    } else if (!shared && this.modeBefore !== undefined) {
      const back = this.modeBefore;
      this.modeBefore = undefined;
      // Another mode chosen meanwhile stays.
      if (mode === 'percent') scales.set(MAIN, { mode: back });
    }
  }

  /** Where `to` would put it, or null when that is where it is. */
  target(key: string, to: string): string | null {
    const e = this.find(key);
    if (!e) return null;
    const own = `cmp:${key}`;
    if (to === 'new') return e.state.pane === own ? null : own;
    const ids = this.c.panes.ids();
    if (to === 'main') return e.state.pane === MAIN ? null : MAIN;
    const at = ids.indexOf(e.state.pane) + (to === 'above' ? -1 : 1);
    return ids[at] ?? null;
  }

  /** From a stored chart. */
  restore(list: readonly CompareState[] | undefined, before: ScaleMode | undefined): void {
    this.modeBefore = before;
    this.apply(list ?? []);
  }

  /** Brings everything to the given list. */
  apply(list: readonly CompareState[]): void {
    const { c } = this;
    const next: Entry[] = [];
    const seen = new Set<string>();
    for (const raw of list) {
      const state = full(raw.key ? raw : { ...raw, key: `c${next.length + 1}` });
      if (seen.has(state.key)) continue;
      seen.add(state.key);
      const old = this.find(state.key);
      if (old && old.state.symbol === state.symbol) {
        const rebuilt = old.state.type !== state.type || old.state.pane !== state.pane;
        old.state = state;
        if (rebuilt) this.rebuild(old);
        else old.view.update(this.drawn(state));
        next.push(old);
      } else {
        try {
          next.push(this.create(state));
        } catch (error) {
          c.leave({ path: ['compares'], raw, at: next.length, error });
        }
      }
    }
    const gone = this.entries.filter((e) => !next.includes(e));
    this.entries = next;
    for (const e of gone) this.drop(e);
    this.settle();
    for (const e of next) e.view.restyle();
    c.legend.refresh();
    this.events.emit('changed', undefined);
  }

  /** Panes and second axes as the list needs them. */
  private settle(): void {
    const { panes, scales } = this.c;
    panes.prune();
    for (const id of panes.ids()) if (id !== MAIN && !panes.anchor(id)) panes.setAnchor(id, null);
    scales.apply();
  }

  private drawn = (s: FullCompare): FullCompare => ({ ...s, visible: s.visible && shownOn(s, this.c.tf) });

  private create(state: FullCompare): Entry {
    const { c } = this;
    c.panes.ensure(state.pane);
    const feed = new CompareFeed(this.api, `${c.id}~cmp~${state.key}`, state.symbol, {
      tf: () => c.tf,
      session: () => c.session,
      adj: () => c.adj,
      zone: () => c.info?.timezone ?? String(c.zone()),
      changed: (what) => {
        if (what === 'live') return this.redrawLive(e);
        if (what === 'bars') {
          e.view.restyle();
          e.view.setData();
          this.events.emit('changed', undefined);
        }
        e.row.refresh();
      },
    });
    const e: Entry = { state, feed, view: new CompareView(c, feed, this.drawn(state), state.pane), row: this.addRow(state.key) };
    this.span((from, to) => feed.cover(from, to));
    return e;
  }

  private rebuild(e: Entry): void {
    const { panes } = this.c;
    panes.ensure(e.state.pane);
    const old = e.view;
    e.view = new CompareView(this.c, e.feed, this.drawn(e.state), e.state.pane);
    e.view.setData();
    if (panes.anchor(old.pane) === old.series) panes.setAnchor(old.pane, null);
    old.destroy();
  }

  private drop(e: Entry): void {
    const { panes } = this.c;
    if (panes.anchor(e.view.pane) === e.view.series) panes.setAnchor(e.view.pane, null);
    e.row.remove();
    e.feed.destroy();
    e.view.destroy();
  }

  private restyle(): void {
    for (const e of this.entries) e.view.update(this.drawn(e.state));
    this.c.legend.refresh();
  }

  // --- Order in the pane ------------------------------------------------------------

  order(key: string, dir: 'front' | 'back' | 'forward' | 'backward'): void {
    const s = this.view(key)?.series;
    if (!s) return;
    const top = s.getPane().getSeries().length - 1;
    const at = s.seriesOrder();
    s.setSeriesOrder({ front: top, back: 0, forward: Math.min(top, at + 1), backward: Math.max(0, at - 1) }[dir]);
  }

  // --- Legend -------------------------------------------------------------------------

  private addRow(key: string): Entry['row'] {
    const { c } = this;
    const state = (): FullCompare | undefined => this.get(key);
    const run = (id: string) => (): void => commands.run(id, { chart: c, ids: [key] });
    return c.legend.add({
      id: key,
      get pane() {
        return state()?.pane ?? MAIN;
      },
      order: -10,
      target: 'compare',
      title: () => this.title(key),
      detail: () => this.find(key)?.feed.info?.exchange ?? '',
      visible: () => {
        const s = state();
        return s !== undefined && this.drawn(s).visible;
      },
      values: (index) => this.values(key, index),
      status: () => {
        const f = this.find(key)?.feed;
        if (f?.error) return { kind: 'error', text: f.error };
        return f?.loading ? { kind: 'loading', text: t('common.loading') } : null;
      },
      onOpen: run('compare.settings'),
      actions: (): LegendAction[] => [
        { id: 'eye', icon: state()?.visible ? 'eye' : 'eye-off', tip: t(state()?.visible ? 'common.hide' : 'common.show'), run: run('compare.visible') },
        { id: 'settings', icon: 'settings', tip: t('common.settings'), run: run('compare.settings') },
        { id: 'remove', icon: 'x', tip: t('common.remove'), run: run('compare.remove') },
      ],
    });
  }

  /** Price at a bar and, on a percent scale, the change since the first visible bar. */
  values(key: string, index: number | null): LegendValue[] {
    const e = this.find(key);
    if (!e) return [];
    const { c } = this;
    const { color, type, up, down } = e.state;
    let i = index ?? c.data.length - 1;
    // The chart's last bar may be of a day the other market has not had yet.
    if (index === null) for (let k = 0; k < 5 && i > 0 && e.view.valueAt(i) === null; k++) i--;
    const v = e.view.valueAt(i);
    const b = e.view.barAt(i);
    if (v === null || !b) return [{ text: '—' }];
    const tint = type === 'candles' || type === 'bars' ? (b.close >= b.open ? up : down) : color;
    const out: LegendValue[] = [{ text: e.view.format(v), color: tint }];
    const first = this.firstVisible(e);
    if (first && c.scales.get(this.scaleOf(e.state)).mode === 'percent') {
      out.push({ text: formatPct(v / first - 1), color: tint });
    }
    return out;
  }

  private scaleOf({ scale, axis, pane }: FullCompare): string {
    const { scales } = this.c;
    return scale === 'second' ? scales.second(pane) : scale === 'none' && axis ? scales.further(pane, axis) : pane;
  }

  private firstVisible(e: Entry): number | null {
    const { from, to } = this.c.visibleBars();
    for (let i = from; i <= to; i++) {
      const v = e.view.valueAt(i);
      if (v !== null) return v;
    }
    return null;
  }
}

export const comparesOf = (c: ChartController | null | undefined): ComparePlugin | undefined => c?.plugin<ComparePlugin>('compare');
