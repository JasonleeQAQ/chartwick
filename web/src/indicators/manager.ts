import type { ChartController } from '../chart/controller';
import { MAIN } from '../chart/panes';
import { HIT, type ChartPlugin } from '../chart/plugins';
import type { PointerInfo } from '../chart/pointer';
import { LazyView } from '../chart/profile/lazy';
import type { ChartCellState, IndicatorInstance, IndicatorScale } from '../chart/state';
import { deepEqual } from '../core/equal';
import { Disposer, Emitter, type Unsub } from '../core/events';
import { getLang, t } from '../core/i18n';
import { shortSymbol } from '../core/format';
import { said } from '../core/said';
import { debounce, whenIdle } from '../core/scheduler';
import { ApiError, isAbort } from '../net/api-first';
import type { IndicatorRunRequest, IndicatorRunResult, InputSpec, ScriptError, WSIndicatorUpdateMsg } from '../net/types';
import type { AnySeries } from '../chart/types/registry';
import type { Values } from '../ui/options';
import { pointerTip } from '../ui/pointer-tip';
import { catalog } from './catalog';
import { barColors } from './bar-colors';
import { mergeIndicatorUpdate, plotValues } from './data';
import { legendRow, nativeText } from './legend-row';
import './messages';
import { indicatorPane, IndicatorEdits } from './manager-edits';
import { declaredScale, RUN_FIELDS, shapeOf, type Entry, type IndicatorApi } from './manager-parts';
import { fullName, shortName } from './names';
import { FINANCIALS } from './option-names';
import { BARS, shownAt } from './order';
import { isNative, nativeDef, nativeValues, type NativeView } from './native/registry';
import { dependents, renamed, sourceRefs, symbolOf } from './sources';
import { styled } from './styles';

export type { IndicatorApi } from './manager-parts';
export { indicatorPane, MOST_INDICATORS, type MoveTarget, type TablePlace } from './manager-edits';

/** Key of the editor's unsaved script on the chart; it is not stored. */
export const PREVIEW = 'pine-preview';

/** What draws them and tells their inputs; fetched with the first values, as the bars do not wait for it. */
let View: typeof import('./render').IndicatorView | undefined;
let textOf: typeof import('./render').inputText | undefined;
const drawing = async (): Promise<void> => void ({ IndicatorView: View, inputText: textOf } = await import('./render'));
/** Needed only when one more of a kind is added; without it that one keeps the colour of its script. */
let tint: typeof import('./tint') | undefined;
const colours = async (): Promise<void> => void (tint ??= await import('./tint').catch(() => undefined));

/** The indicators of one chart: which there are, their values, look, legend and live updates. */
export class IndicatorManager extends IndicatorEdits implements ChartPlugin {
  readonly id = 'indicators';
  readonly events = new Emitter<{
    changed: void;
    selected: void;
    /** New values of an indicator, by its key */
    updated: string;
    /** Key of a strategy with new results */
    strategy: string;
  }>();
  private entries: Entry[] = [];
  private selected: string | null = null;
  private readonly off = new Disposer();
  private readonly rerunSoon = debounce(() => void this.runAll(true), 350);
  private readonly rangeSoon = debounce(() => this.runVisible(), 400);

  constructor(private readonly api: IndicatorApi) {
    super();
  }

  attach(c: ChartController): Unsub {
    this.c = c;
    this.off.add(
      c.panes.claim('indicators', { panes: () => this.entries.map((e) => e.pane) }),
      c.scales.claimSecond('indicators', () =>
        this.entries
          .filter((e) => e.inst.visible && this.offMain(e.inst))
          .map((e) => ({ pane: e.pane, series: e.view?.anchor ?? null, axis: e.inst.scale === 'none' ? e.inst.axis : '', all: e.view?.valued(), name: e.name })),
      ),
      this.api.onUpdate((m) => this.onUpdate(m)),
      this.api.onError((m) => {
        const e = m.chart === c.id ? this.find(m.key) : undefined;
        if (!e) return;
        e.error = said(m.error, m.zh);
        e.failure = m;
        e.row.refresh();
        this.events.emit('changed', undefined);
      }),
      c.events.on('status', (s) => {
        if (s.state === 'loading') this.clearResults();
        if (s.state === 'ready') void this.runAll(false);
        // Without bars no script runs, and only a run or the catalogue tells an indicator's name.
        else if (s.state === 'error' && this.entries.some((e) => !e.native && !catalog.get(e.inst.id))) this.readNames();
      }),
      c.events.on('bars', (ch) => {
        if (ch.reason === 'live') {
          if (ch.from === c.data.length - 1) for (const e of this.entries) e.view?.barAppended();
          if (c.replay) void this.follow();
          return;
        }
        if (ch.reason === 'load') return;
        for (const e of this.entries) if (e.result) e.view?.update(e.result);
        if (c.replay && ch.reason !== 'older') void this.follow();
        else if (ch.reason === 'older' || ch.reason === 'newer') this.rerunSoon();
      }),
      c.events.on('range', () => {
        if (this.entries.some((e) => e.raw?.visibleRange)) this.rangeSoon();
      }),
      c.pointer.use({ hover: (p) => this.hoverTip(p) }, { order: 45 }),
      c.events.on('settings', () => {
        for (const e of this.entries) e.view?.applyOptions();
      }),
      c.events.on('type', () => {
        for (const e of this.entries) e.view?.mainSeriesChanged();
        this.restack();
      }),
      c.events.on('info', () => {
        for (const e of this.entries) e.view?.applyOptions();
      }),
      // Scripts may choose colours by the chart's background.
      c.events.on('theme', () => void this.runAll(true)),
      c.events.on('click', (p) => {
        this.select(p.area === 'pane' ? (c.hitTest(p)?.ids?.[0] ?? null) : null);
        if (p.touch) this.hoverTip(p);
      }),
      c.addHitTester({
        order: HIT.indicator,
        test: (p) => {
          for (const e of this.entries.slice().reverse()) {
            const hit = e.native ? e.native.hit(p) : e.view?.hit(p);
            if (hit) {
              return {
                target: typeof hit === 'object' && 'table' in hit ? 'script.table' : 'indicator',
                ids: [e.inst.key],
                data: hit,
                title: this.label(e.inst.key),
                cursor: 'pointer',
                open: 'indicator.settings',
              };
            }
          }
          return null;
        },
      }),
    );
    this.apply(c.initial.indicators ?? []);
    return () => {
      this.rerunSoon.cancel();
      this.rangeSoon.cancel();
      pointerTip(null);
      this.c.barColor = null;
      for (const e of this.entries) this.drop(e);
      this.entries = [];
      this.off.dispose();
      this.events.clear();
    };
  }

  snapshot(): Partial<ChartCellState> {
    return { indicators: this.list().filter((i) => i.id) };
  }

  // --- Reading ----------------------------------------------------------------

  /** From the lowest to the topmost. */
  list(): IndicatorInstance[] {
    return this.entries.map((e) => e.inst);
  }

  protected names(): Map<string, string> {
    return new Map(this.entries.map((e) => [e.inst.key, e.name]));
  }

  /** The tooltip of a label, box or table cell */
  private hoverTip(p: PointerInfo | null): null {
    let text: string | null = null;
    if (p?.area === 'pane') for (let i = this.entries.length - 1; i >= 0 && text === null; i--) text = this.entries[i].view?.tipAt(p) ?? null;
    pointerTip(text ? { text, x: p?.clientX ?? 0, y: p?.clientY ?? 0 } : null);
    return null;
  }

  private find(key: string): Entry | undefined {
    return this.entries.find((e) => e.inst.key === key);
  }

  result = (key: string): IndicatorRunResult | undefined => this.find(key)?.result;
  /** Without the user's styles */
  raw = (key: string): IndicatorRunResult | undefined => this.find(key)?.raw;
  /** Why an indicator has no result, if it is not just on its way */
  problem = (key: string): string | undefined => this.find(key)?.error;
  failure = (key: string): ScriptError | undefined => this.find(key)?.failure;
  nativeView = (key: string): NativeView | undefined => this.find(key)?.native?.view ?? undefined;
  source = (key: string): string | undefined => this.find(key)?.source;

  /** On the second scale or a further one, whose axis has to be there */
  private offMain = (i: IndicatorInstance): boolean => this.scaleOf(i.key) === 'second' || (i.scale === 'none' && Boolean(i.axis));

  protected declaredScale(key: string): IndicatorScale {
    const e = this.find(key);
    return e ? declaredScale(e.pane, e.result, this.c.scales.side()) : 'pane';
  }

  paneOf(key: string): string {
    return this.find(key)?.pane ?? MAIN;
  }
  /** What the visible indicators of a pane show at a bar, for drawings that snap to it. */
  valuesIn = (pane: string, time: number): number[] =>
    this.entries
      .filter((e) => e.pane === pane && shownAt(e.inst, this.c.tf))
      .flatMap((e) => (e.result ? plotValues(e.result, time) : []))
      .flatMap((v) => (v.value === null ? [] : [v.value]));

  title(key: string): string {
    const e = this.find(key);
    return e ? fullName(e) : key;
  }

  /** As the legend names it, told apart from others of its kind: "EMA 9" */
  label(key: string): string {
    const e = this.find(key);
    return e ? [shortName(e), this.inputText(key)].filter(Boolean).join(' ') : key;
  }

  inputText(key: string): string {
    const e = this.find(key);
    if (!e) return '';
    if (isNative(e.inst.id)) return nativeText(e.inst, e.native);
    // The inputs come with the first values.
    return !textOf ? '' : textOf(e.inst, e.raw?.inputs ?? [], (k) => {
      const from = this.find(k);
      return from ? shortName(from) : shortSymbol(symbolOf(k) ?? k);
    });
  }

  /** Input values as they are used now: the script's defaults with the user's on top. */
  inputValues(key: string): { specs: InputSpec[]; values: Record<string, unknown>; defaults: Record<string, unknown> } {
    const e = this.find(key);
    const specs = e?.raw?.inputs ?? [];
    const defaults = Object.fromEntries(specs.map((s) => [s.id, s.default]));
    const now = Object.fromEntries(specs.map((s) => [s.id, e?.inst.inputs?.[s.id] ?? s.value ?? s.default]));
    return { specs, values: now, defaults };
  }

  // --- The editor's unsaved script --------------------------------------------------

  /** Runs source on this chart. Throws what the server says about it. */
  async preview(source: string, scriptId: string | null, name: string, profile = false): Promise<IndicatorRunResult> {
    const there = this.find(scriptId ? (this.entries.find((e) => e.inst.id === scriptId)?.inst.key ?? '') : PREVIEW);
    const req = { ...this.request(), ...(there && this.partsOf(there)), id: scriptId ?? undefined, source, profile };
    const result = (await this.api.run(req)) as IndicatorRunResult;
    const key = scriptId ? (this.entries.find((e) => e.inst.id === scriptId)?.inst.key ?? this.newKey()) : PREVIEW;
    if (!this.find(key)) {
      this.pendingNames.set(key, result.title || name);
      this.apply([...this.list(), { key, id: scriptId ?? '', visible: true }], undefined, true);
      if (scriptId) this.c.changed();
    }
    const e = this.find(key);
    if (e) {
      e.abort?.abort();
      e.source = source;
      e.name = result.title || name;
      this.show(e, result);
      this.subscribe();
    }
    return result;
  }

  /** The script was saved: charts that use it run it anew, and its preview, if there is one, becomes a normal indicator. */
  scriptSaved(id: string, name: string, previewed = false): void {
    const p = previewed ? this.find(PREVIEW) : undefined;
    if (p) {
      const key = this.newKey();
      this.pendingNames.set(key, name);
      this.apply(renamed(this.list(), PREVIEW, key).map((i) => (i.key === key ? { ...i, id } : i)), undefined, true);
      const e = this.find(key);
      // What the preview showed stays until the saved text has run.
      if (e && p.raw) this.show(e, p.raw);
      if (e) void this.run(e, true).then(() => this.subscribe());
      this.c.changed();
      return;
    }
    for (const e of this.entries) {
      if (e.inst.id !== id) continue;
      e.name = name;
      e.source = undefined;
      void this.run(e, true).then(() => this.subscribe());
    }
  }

  scriptDeleted(id: string): void {
    const rest = this.list().filter((i) => i.id !== id);
    if (rest.length === this.entries.length) return;
    this.apply(rest);
    this.c.changed();
  }

  // --- Order on the chart ----------------------------------------------------------------

  /** Brings the series on the chart into the order of `stack`. */
  private restack(): void {
    const { lwc, panes } = this.c;
    for (const pane of panes.ids()) {
      const known = this.stack(pane).flatMap((k) => (k === BARS ? [this.c.mainSeries()] : (this.find(k)?.view?.seriesIn(pane) ?? [])));
      const all = lwc.panes()[panes.index(pane)]?.getSeries() ?? [];
      // Series of other features (volume, compared symbols) stay on their side of the bars.
      const rest = all.filter((s) => !known.includes(s as AnySeries)).sort((a, b) => a.seriesOrder() - b.seriesOrder());
      const pivot = (pane === MAIN ? this.c.mainSeries() : known[0])?.seriesOrder() ?? Infinity;
      const behind = rest.filter((s) => s.seriesOrder() < pivot);
      const front = rest.filter((s) => s.seriesOrder() >= pivot);
      [...behind, ...known, ...front].forEach((s, i) => {
        if (s.seriesOrder() !== i) s.setSeriesOrder(i);
      });
    }
  }

  // --- Applying a list ----------------------------------------------------------------

  /** Makes the chart show exactly these indicators, touching only what differs. */
  apply(list: readonly IndicatorInstance[], names?: Map<string, string>, skipRun = false): void {
    const next: Entry[] = [];
    const old = new Map(this.entries.map((e) => [e.inst.key, e]));
    const toRun: Entry[] = [];
    for (const inst of list) {
      const e = old.get(inst.key);
      if (!e || e.inst.id !== inst.id) {
        const made = this.makeOrLeave(inst, names?.get(inst.key) ?? this.pendingNames.get(inst.key) ?? '', next.length);
        this.pendingNames.delete(inst.key);
        if (!made) continue;
        next.push(made);
        if (!skipRun) toRun.push(made);
        continue;
      }
      old.delete(inst.key);
      const was = e.inst;
      e.inst = inst;
      next.push(e);
      if (e.native) e.native.restyle();
      else if (RUN_FIELDS.some((k) => !deepEqual(was[k], inst[k]))) {
        toRun.push(e);
        this.restyle(e);
      }
      else if ((was.pane ?? '') !== (inst.pane ?? '') || was.layer !== inst.layer) this.render(e);
      else if (!deepEqual(was.styles, inst.styles)) this.restyle(e);
      else if (!deepEqual(was, inst)) e.view?.setInstance(inst);
    }
    for (const e of old.values()) this.drop(e);
    this.entries = next;
    const fed = dependents(this.list(), [...toRun.map((e) => e.inst.key), ...old.keys()]);
    for (const e of next) if (fed.includes(e.inst.key) && !toRun.includes(e)) toRun.push(e);
    this.paintBars();
    if (this.selected && !this.find(this.selected)) this.selected = null;
    this.prunePanes();
    this.c.scales.apply();
    this.restack();
    this.refreshRows();
    // The names in Chinese are in the catalogue only, and those of the figures of reports.
    const unknown = this.entries.filter((e) => !e.native && !catalog.get(e.inst.id));
    if (unknown.some((e) => getLang() === 'zh' || e.inst.id === FINANCIALS)) this.readNames();
    // Their menus ask it what each one can do.
    else if (unknown.length > 0) whenIdle(() => void catalog.load().catch(() => undefined));
    this.events.emit('changed', undefined);
    if (this.c.data.length > 0 && toRun.length > 0) {
      void Promise.all(toRun.map((e) => this.run(e, true))).then(() => this.subscribe());
    } else this.subscribe();
  }

  private readNames(): void {
    void catalog.load().then(() => {
      this.refreshRows();
      this.events.emit('changed', undefined);
    }, () => undefined);
  }

  private makeOrLeave(inst: IndicatorInstance, name: string, at: number): Entry | null {
    try {
      return this.make(inst, name);
    } catch (error) {
      this.c.leave({ path: ['indicators'], raw: inst, at, error });
      return null;
    }
  }

  private make(inst: IndicatorInstance, name: string): Entry {
    const own = indicatorPane(inst.key);
    const pane = inst.pane ?? (this.c.panes.expects(own) ? own : MAIN);
    if (pane !== MAIN) this.c.panes.ensure(pane);
    const e: Entry = { inst, name, pane, loading: true, row: { refresh: () => undefined, remove: () => undefined } };
    const host = {
      values: () => nativeValues(e.inst.id, e.inst.inputs),
      visible: () => shownAt(e.inst, this.c.tf),
      order: (): 'top' | 'bottom' => (e.inst.layer === 1 ? 'top' : 'bottom'),
      changed: () => e.row.refresh(),
      change: (patch: Values) => this.setOptions(e.inst.key, patch),
    };
    if (isNative(inst.id)) {
      e.native = new LazyView(async () => {
        const known = nativeDef(inst.id);
        if (!known) await import('./native/defs');
        const def = known ?? nativeDef(inst.id);
        // From a newer version: the server would not know it either.
        if (!def) throw new Error(t('ind.unknown', { id: inst.id }));
        const view = await def.load();
        if (!known) this.events.emit('changed', undefined); // now it has a name
        return () => view(this.c, host);
      }, host.changed);
    }
    this.addRow(e);
    return e;
  }

  private drop(e: Entry): void {
    e.abort?.abort();
    e.view?.destroy();
    e.view = undefined;
    e.native?.destroy();
    e.native = undefined;
    e.row.remove();
  }

  // --- Running -------------------------------------------------------------------------

  private limit(): number {
    return Math.min(Math.max(this.c.data.allSourceBars().length, 500), 5000);
  }

  private request(): IndicatorRunRequest {
    const { symbol, tf, session, adj, theme } = this.c;
    const req = { symbol, tf, session, adj, theme, limit: this.limit() };
    const last = this.c.replay && this.c.data.allSourceBars().at(-1);
    if (!last) return req;
    const { time: at, open: o, high, low, close, volume } = last;
    // The bar as the chart has it: the server's may already be complete.
    const bar = { t: at, o, h: high, l: low, c: close, v: volume };
    // A run goes on from the one before only while it is for as many bars.
    return { ...req, limit: Math.min(Math.ceil((req.limit + 100) / 1000) * 1000, 5000), to: at, ...(this.c.replayOpen ? { bar, until: this.c.replay?.time } : {}) };
  }

  private following = false;
  private behind = false;

  /** Replay: runs the indicators for the bars there are now; steps that come meanwhile share one more run. */
  private async follow(): Promise<void> {
    this.behind = true;
    if (this.following) return;
    this.following = true;
    try {
      while (this.behind && this.c.replay && this.c.data.length > 0) {
        this.behind = false;
        await Promise.all(this.entries.map((e) => (e.loading ? undefined : this.run(e, true))));
      }
    } finally {
      this.following = false;
    }
  }

  /** The request that gave an indicator its present values. */
  runRequest(key: string): IndicatorRunRequest | null {
    const e = this.find(key);
    return e?.result ? this.requestOf(e) : null;
  }

  private requestOf(e: Entry): IndicatorRunRequest {
    return { ...this.request(), ...this.partsOf(e) };
  }

  private clearResults(): void {
    this.rerunSoon.cancel();
    for (const e of this.entries) {
      e.abort?.abort();
      e.view?.destroy();
      e.view = undefined;
      e.raw = undefined;
      e.result = undefined;
      e.range = undefined;
      e.loading = true;
      e.error = e.failure = undefined;
    }
    this.syncAnchors();
    this.refreshRows();
  }

  /** `quiet` keeps the old values on screen until the new ones are there. */
  private async runAll(quiet: boolean): Promise<void> {
    if (this.entries.length === 0 || this.c.data.length === 0) return this.subscribe();
    await Promise.all(this.entries.map((e) => this.run(e, quiet)));
    this.subscribe();
  }

  private async run(e: Entry, quiet: boolean): Promise<void> {
    if (e.native) return;
    e.abort?.abort();
    const abort = (e.abort = new AbortController());
    e.loading = !quiet || !e.result;
    e.error = e.failure = undefined;
    e.row.refresh();
    try {
      const before = this.c.replay && quiet ? e.raw : undefined;
      const req = { ...this.requestOf(e), rev: before?.rev };
      const [result] = await Promise.all([this.api.run(req, abort.signal), drawing()]);
      // Only now: `add` starts the run before it knows its step.
      if (this.fresh.has(e.inst.key) && this.entries.some((x) => x !== e && x.inst.id === e.inst.id)) await colours();
      if (abort.signal.aborted || !this.entries.includes(e)) return;
      if (before && 'delta' in result) this.merge(e, before, result);
      else this.show(e, result as IndicatorRunResult);
    } catch (err) {
      if (abort.signal.aborted || isAbort(err)) return;
      e.loading = false;
      e.error = (err as Error).message;
      e.failure = err instanceof ApiError ? err.scriptError : undefined;
      e.row.refresh();
      this.events.emit('changed', undefined);
    }
  }

  /** What the server is told about one indicator, in a run and in a subscription */
  private partsOf(e: Entry): Pick<IndicatorRunRequest, 'id' | 'source' | 'inputs' | 'strategy' | 'sources' | 'calcTf' | 'waitClose' | 'visibleFrom' | 'visibleTo'> {
    const { inputs, strategy, calcTf, waitClose } = e.inst;
    return {
      ...(e.source ? { source: e.source } : { id: e.inst.id }),
      inputs,
      strategy,
      calcTf,
      waitClose,
      sources: sourceRefs(e.inst, (k) => this.find(k)),
      visibleFrom: e.range?.from,
      visibleTo: e.range?.to,
    };
  }

  private seenRange(): { from: number; to: number } | undefined {
    const { data } = this.c;
    const vis = this.c.visibleBars();
    const [a, b] = [data.bars[vis.from], data.bars[vis.to]];
    return a && b ? { from: a.srcFrom, to: b.srcTo } : undefined;
  }

  /** Scripts that read the visible range are worked out again when it is another one. */
  private runVisible(): void {
    const range = this.seenRange();
    const stale = this.entries.filter((e) => e.raw?.visibleRange && range && !deepEqual(e.range, range));
    for (const e of stale) e.range = range;
    if (stale.length > 0) void Promise.all(stale.map((e) => this.run(e, true))).then(() => this.subscribe());
  }

  private show(e: Entry, raw: IndicatorRunResult): void {
    e.loading = false;
    e.error = e.failure = undefined;
    e.raw = raw;
    this.tellApart(e, raw);
    this.restyle(e);
    this.paintBars();
    if (raw.visibleRange && !e.range) this.rangeSoon();
    e.row.refresh();
    this.events.emit('changed', undefined);
    if (raw.strategy) this.events.emit('strategy', e.inst.key);
  }

  /** One more of a kind gets a colour of its own, as part of the step that added it; those that are there keep theirs. */
  private tellApart(e: Entry, raw: IndicatorRunResult): void {
    const { key, id, styles: was } = e.inst;
    const step = this.fresh.get(key);
    this.fresh.delete(key);
    if (!step || !tint) return;
    const drawn = (f: (x: Entry) => boolean): IndicatorRunResult[] => this.entries.flatMap((x) => (x !== e && x.result && f(x) ? [x.result] : []));
    const styles = tint.apart(raw, was, drawn((x) => x.inst.id === id), drawn((x) => x.pane === (raw.pane === 'separate' ? e.pane : MAIN)));
    if (styles === was) return;
    e.inst = { ...e.inst, styles };
    step.after = step.after.map((i) => (i.key === key ? { ...i, styles } : i));
    this.c.changed();
  }

  /** Puts the user's look on the values there are. */
  private restyle(e: Entry): void {
    if (!e.raw) return;
    const was = e.result;
    const result = (e.result = styled(e.raw, e.inst.styles));
    if (e.view && was && deepEqual(shapeOf(was), shapeOf(result))) {
      e.view.update(result);
      e.view.setInstance(e.inst);
    } else this.render(e);
    e.row.refresh();
  }

  private painted = false;

  /** Gives the bars the colours of barcolor(); `since`: only from this source time on. */
  private paintBars(since?: number): void {
    const { c } = this;
    const by = barColors(this.entries.filter((e) => e.result && shownAt(e.inst, c.tf)).map((e) => e.result as IndicatorRunResult));
    if (!by && !this.painted) return;
    this.painted = by !== null;
    c.barColor = by && ((i) => by(c.data.bars[i].srcTo));
    c.recolor(since === undefined ? 0 : c.data.indexAt(since));
  }

  private render(e: Entry): void {
    if (!e.result) return;
    if (!View) {
      // Values that came with the indicator, as from the editor, before any were asked for.
      void drawing().then(() => !e.view && this.entries.includes(e) && this.render(e), () => undefined);
      return;
    }
    const pane = e.inst.pane ?? (e.result.pane === 'separate' ? indicatorPane(e.inst.key) : MAIN);
    const moved = pane !== e.pane;
    if (pane !== MAIN) this.c.panes.ensure(pane);
    e.pane = pane;
    e.view?.destroy();
    e.view = new View(this.c, e.inst.key, pane, e.result, e.inst);
    if (e.inst.key === this.selected) e.view.select(true);
    this.syncAnchors();
    this.prunePanes();
    if (this.offMain(e.inst)) this.c.scales.apply();
    this.restack();
    if (moved) {
      e.row.remove();
      this.addRow(e);
    }
  }

  /** Each pane takes its price scale from the first indicator in it. */
  private syncAnchors(): void {
    for (const id of this.c.panes.ids()) {
      if (id === MAIN) continue;
      const first = this.entries.find((e) => e.pane === id && e.view?.anchor);
      this.c.panes.setAnchor(id, first?.view?.anchor ?? null);
    }
  }

  private prunePanes(): void {
    this.c.panes.prune();
    this.syncAnchors();
  }

  private merge(e: Entry, base: IndicatorRunResult, m: WSIndicatorUpdateMsg): void {
    e.loading = false;
    e.error = e.failure = undefined;
    e.raw = { ...mergeIndicatorUpdate(base, m), rev: m.rev };
    e.result = styled(e.raw, e.inst.styles);
    const since = m.delta ? m.t[0] : undefined;
    e.view?.update(e.result, since);
    if (e.result.barcolors) this.paintBars(since);
    this.syncAnchors();
    e.row.refresh();
    this.events.emit('updated', e.inst.key);
    if (e.result.strategy) this.events.emit('strategy', e.inst.key);
  }

  private subscribe(): void {
    // Live values would show what a replay has not come to.
    if (this.c.replay) return this.api.subscribe(this.c.id, []);
    const { theme } = this.c;
    const limit = this.limit();
    this.api.subscribe(
      this.c.id,
      this.entries
        .filter((e) => !isNative(e.inst.id) && (e.result || !e.error) && (e.inst.id || e.source))
        .map((e) => ({
          key: e.inst.key,
          ...this.partsOf(e),
          limit,
          theme,
          rev: e.raw?.rev,
        })),
    );
  }

  private onUpdate(m: WSIndicatorUpdateMsg): void {
    if ((m.chart ?? '') !== this.c.id || m.symbol !== this.c.symbol || m.tf !== this.c.tf) return;
    const e = this.find(m.key);
    if (!e?.raw || e.loading || this.c.replay) return;
    this.merge(e, e.raw, m);
  }

  // --- Legend and selection ---------------------------------------------------------------

  select(key: string | null): void {
    const next = key && this.find(key) ? key : null;
    if (next === this.selected) return;
    this.selected = next;
    for (const e of this.entries) e.view?.select(e.inst.key === next);
    this.refreshRows();
    this.events.emit('selected', undefined);
  }

  get selection(): string | null {
    return this.selected;
  }

  private refreshRows(): void {
    for (const e of this.entries) e.row.refresh();
  }

  private addRow(e: Entry): void {
    e.row = this.c.legend.add(legendRow(this.c, this, e, () => shortName(e)));
  }
}

export const indicatorsOf = (c: ChartController | null | undefined): IndicatorManager | undefined =>
  c?.plugin<IndicatorManager>('indicators');
