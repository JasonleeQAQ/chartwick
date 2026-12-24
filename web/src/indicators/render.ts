import { LineSeries, type AutoscaleInfo, type IPriceLine, type UTCTimestamp } from 'lightweight-charts';
import type { ChartController } from '../chart/controller';
import { MAIN } from '../chart/panes';
import { lineDistance } from '../chart/plugins/series-hit';
import type { PointerInfo } from '../chart/pointer';
import type { IndicatorInstance } from '../chart/state';
import { lineStyle, lineWidth } from '../chart/theme';
import type { AnySeries } from '../chart/types/registry';
import type { CandleResult, IndicatorRunResult, PlotResult } from '../net/types';
import type { Placement } from './data';
import { plotPoints } from './plot-points';
import type { TipArea } from './draw/place';
import { drawPlot, paintedPlot } from './draw/plots';
import { Layer } from './layer';
import { Handles } from './handles';
import { digitsOf } from './legend-values';
import { declaredScale } from './manager-parts';
import { shownAt } from './order';
import { hasBack, hasFront, paintBack, paintFront, paintTables, split } from './paint';
import { plotName } from './plot-names';
import { addCandleSeries, addPlotSeries, candlePoints } from './plot-series';
import { drawBackground, drawFill } from './draw/fills';

export { barColors } from './bar-colors';
export { mergeIndicatorUpdate, plotValues } from './data';
export { pointerTip } from '../ui/pointer-tip';
export { inputText } from './input-text';
export { legendValues } from './legend-values';
export { styled } from './styles';

interface DrawnPlot {
  kind: 'plot' | 'candle';
  index: number;
  order: number;
  pane: string;
  series: AnySeries;
  /** Paints the plot, where the series does not */
  layer: Layer | null;
  /** The marks on it while the indicator is selected */
  marks: Handles | null;
  /** Display bars it has data for */
  count: number;
}

/** Back, front and tables of one pane */
interface Sheets {
  back: Layer;
  front: Layer;
  tables: Layer;
}

const HIDDEN = 'rgba(0, 0, 0, 0)';

/** The Lightweight Charts objects of one indicator on one chart. */
export class IndicatorView {
  /** Holds the price scale the indicator's own drawings use */
  anchor: AnySeries | null = null;
  private plots: DrawnPlot[] = [];
  private filler: AnySeries | null = null;
  private lines: IPriceLine[] = [];
  private linesOn: AnySeries | null = null;
  private readonly own: Sheets;
  /** What a script of another pane puts on the bars by force */
  private readonly forced: Sheets | null;

  constructor(
    private readonly c: ChartController,
    readonly key: string,
    readonly pane: string,
    private result: IndicatorRunResult,
    private inst: IndicatorInstance,
  ) {
    this.own = this.sheets();
    this.forced = pane === MAIN ? null : this.sheets();
    const items: Array<{ kind: 'plot' | 'candle'; p: PlotResult | CandleResult; order: number }> = [
      ...result.plots.map((p) => ({ kind: 'plot' as const, p, order: p.order ?? 0 })),
      ...(result.candles ?? []).map((p) => ({ kind: 'candle' as const, p, order: p.order ?? 0 })),
    ].filter((x) => !x.p.hidden);
    if (result.explicitOrder) items.sort((a, b) => a.order - b.order);
    for (const { kind, p, order } of items) {
      const pane = p.forceOverlay ? MAIN : this.pane;
      const at = this.c.panes.index(pane);
      const series =
        kind === 'plot' ? addPlotSeries(c, p as PlotResult, this.scaleId(pane), at) : addCandleSeries(c, p as CandleResult, this.scaleId(pane), at);
      const layer = this.plotLayer(kind, p.index, order);
      layer?.attachTo(series);
      this.plots.push({ kind, index: p.index, order, pane, series, layer, marks: null, count: 0 });
    }
    this.setAllData();
    this.chooseAnchor();
    this.applyOptions();
  }

  private sheets(): Sheets {
    const { c } = this;
    // In front of the bars also what else lies behind them, for a script that asks for it.
    const above = this.result.aboveChart && this.inst.layer !== -1;
    return { back: new Layer(c, above ? 'normal' : 'bottom', paintBack), front: new Layer(c, 'normal', paintFront), tables: new Layer(c, 'top', paintTables) };
  }

  /** Paints one plot; with an explicit order also the areas the script calls right after it. */
  private plotLayer(kind: 'plot' | 'candle', index: number, order: number): Layer | null {
    const plot = kind === 'plot' ? this.result.plots.find((p) => p.index === index) : undefined;
    const painted = plot !== undefined && paintedPlot(plot);
    const { explicitOrder } = this.result;
    if (!painted && !explicitOrder) return null;
    return new Layer(this.c, 'normal', (s, p, res) => {
      const now = painted ? res.plots.find((x) => x.index === index) : undefined;
      if (now) drawPlot(s, p, res, now);
      if (!explicitOrder) return;
      const next = Math.min(...this.plots.map((d) => d.order).filter((o) => o > order));
      const mine = <T extends { order?: number }>(x: T): boolean => (x.order ?? 0) > order && (x.order ?? 0) < next;
      const later = [
        ...(res.bgcolors ?? []).filter(mine).map((b) => ({ order: b.order ?? 0, draw: () => drawBackground(s, p, res, b) })),
        ...(res.fills ?? []).filter(mine).map((f) => ({ order: f.order ?? 0, draw: () => drawFill(s, p, res, f) })),
      ];
      for (const x of later.sort((a, b) => a.order - b.order)) x.draw();
    });
  }

  private placement(): Placement {
    const { data, time } = this.c;
    return {
      length: data.length,
      axis: (i) => (i < data.length ? data.axis[i] : time.futureAxisTime(i)),
      source: (i) => data.bars[i].srcTo,
    };
  }

  private scaleId(pane: string): string {
    const side = this.c.scales.side();
    const scale = this.inst.scale ?? declaredScale(pane, this.result, side);
    // What it draws over the bars from a pane of its own is not on the axis it has there.
    return this.c.scales.idOf(scale, pane === this.pane ? this.inst.axis : '', `${this.key}-${pane}`);
  }

  private get ownAxis(): boolean {
    return this.inst.scale === 'none' && Boolean(this.inst.axis);
  }

  /** The series whose newest values an axis of its own shows. */
  valued(): AnySeries[] {
    return this.plots.filter((d) => d.pane === this.pane && !this.itemOf(d)?.noScale).map((d) => d.series);
  }

  private itemOf(d: DrawnPlot): PlotResult | CandleResult | undefined {
    return (d.kind === 'plot' ? this.result.plots : this.result.candles)?.find((p) => p.index === d.index);
  }

  private points(d: DrawnPlot, place: Placement, from = 0): Array<{ time: unknown }> {
    const p = this.itemOf(d);
    if (!p) return [];
    if (d.kind === 'candle') return candlePoints(this.result.t, p as CandleResult, place, from) as Array<{ time: unknown }>;
    const plot = p as PlotResult;
    return plotPoints(this.result.t, plot, plot.style === 'columns', place, from);
  }

  /** Hands over all points, e.g. after older bars were put in front. */
  setAllData(): void {
    const place = this.placement();
    for (const d of this.plots) {
      d.series.setData(this.points(d, place) as never);
      d.count = place.length;
    }
    this.fillEmptyPane();
  }

  /** New values from display bar `from` on; everything before is unchanged. */
  private updateTail(from: number): void {
    const place = this.placement();
    for (const d of this.plots) {
      if (this.itemOf(d)?.offset || place.length < d.count || place.length - from > 50 || d.count === 0) {
        d.series.setData(this.points(d, place) as never);
      } else {
        const lastTime = this.c.data.axis[d.count - 1];
        for (const pt of this.points(d, place, from)) d.series.update(pt as never, (pt.time as number) < lastTime);
      }
      d.count = place.length;
    }
    this.fillEmptyPane();
  }

  /** Takes a merged result; `since` is the first source time that changed (undefined: everything). */
  update(result: IndicatorRunResult, since?: number): void {
    this.result = result;
    if (since === undefined) this.setAllData();
    else this.updateTail(Math.max(0, this.c.data.indexAt(since)));
    this.chooseAnchor();
    this.showSheets();
  }

  /** A new bar started before its indicator values came: plots reaching into the future must move with it. */
  barAppended(): void {
    if (this.plots.some((d) => (this.itemOf(d)?.offset ?? 0) > 0)) this.setAllData();
  }

  /** Without any value in its pane the scale has no range; levels or drawn objects provide one. */
  private fillEmptyPane(): void {
    if (this.pane === MAIN) return;
    const own = this.plots.some((d) => d.pane === this.pane && this.hasValues(d));
    if (own || this.c.data.length === 0) {
      if (this.filler && own) {
        const old = this.filler;
        this.filler = null;
        if (this.anchor === old) this.chooseAnchor();
        this.c.lwc.removeSeries(old);
      }
      return;
    }
    this.filler ??= this.c.lwc.addSeries(
      LineSeries,
      {
        color: HIDDEN,
        lineVisible: false,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: false,
        priceScaleId: this.scaleId(this.pane),
      },
      this.c.panes.index(this.pane),
    ) as AnySeries;
    const mine = split(this.result, false);
    const levels = [
      ...(mine.hlines ?? []).map((x) => x.price),
      ...(mine.lines ?? []).flatMap((x) => [x.y1, x.y2]),
      ...(mine.boxes ?? []).flatMap((x) => [x.top, x.bottom]),
      ...(mine.polylines ?? []).flatMap((x) => x.points.map((q) => q.p)),
      ...(mine.labels ?? []).flatMap((x) => (x.y === undefined ? [] : [x.y])),
    ].filter(Number.isFinite);
    const lo = levels.reduce((a, b) => Math.min(a, b), levels[0] ?? 0);
    const hi = levels.reduce((a, b) => Math.max(a, b), levels[0] ?? 1);
    this.filler.applyOptions({
      autoscaleInfoProvider: (): AutoscaleInfo => ({ priceRange: { minValue: lo, maxValue: hi === lo ? lo + 1 : hi } }),
    });
    this.filler.setData(this.c.data.axis.map((t) => ({ time: t as UTCTimestamp, value: lo })) as never);
  }

  private hasValues(d: DrawnPlot): boolean {
    const p = this.itemOf(d);
    const list = p && ('values' in p ? p.values : p.c);
    return list?.some((v) => v !== null && Number.isFinite(v)) ?? false;
  }

  /** The series whose scale the drawings and levels use. It must hold a value, or nothing has a height. */
  private chooseAnchor(): void {
    const own = this.plots.filter((d) => d.pane === this.pane && this.hasValues(d)).map((d) => d.series);
    const last = this.filler ?? (this.pane === MAIN ? this.c.mainSeries() : null);
    const next = own[0] ?? last;
    this.attach(this.own, next, own.at(-1) ?? last);
    if (this.forced) this.attach(this.forced, this.c.mainSeries(), this.c.mainSeries());
    if (next === this.anchor) return;
    this.clearLines();
    this.anchor = next;
    this.showSheets();
    this.drawLines();
  }

  /** The front is painted with the uppermost series, so that it covers all of them. */
  private attach(to: Sheets, back: AnySeries | null, front: AnySeries | null): void {
    to.back.attachTo(back);
    to.front.attachTo(front);
    to.tables.attachTo(back);
  }

  private showSheets(): void {
    const visible = shownAt(this.inst, this.c.tf);
    const fill = (to: Sheets, all: IndicatorRunResult): void => {
      const first = Math.min(...this.plots.map((d) => d.order));
      const early = <T extends { order?: number }>(x: T): boolean => (x.order ?? 0) < first;
      const res = all.explicitOrder ? { ...all, fills: all.fills?.filter(early), bgcolors: all.bgcolors?.filter(early) } : all;
      to.back.show(visible && hasBack(res) ? res : null);
      to.front.show(visible && hasFront(res) ? res : null);
      to.tables.show(visible && !this.inst.tables && res.tables?.length ? res : null);
    };
    fill(this.own, this.forced ? split(this.result, false) : this.result);
    if (this.forced) fill(this.forced, split(this.result, true));
    for (const d of this.plots) d.layer?.show(visible ? this.result : null);
  }

  /** Call before the main series is replaced, and once more after: it may be the anchor. */
  mainSeriesChanged(): void {
    const sheets = this.forced ?? (this.plots.some((d) => d.series === this.anchor) ? null : this.own);
    if (!sheets) return;
    // The old series is gone, and with it everything that was attached to it.
    for (const l of [sheets.back, sheets.front, sheets.tables]) l.orphan();
    if (!this.forced) {
      this.anchor = null;
      this.lines = [];
      this.linesOn = null;
    }
    this.chooseAnchor();
    this.showSheets();
  }

  private clearLines(): void {
    for (const l of this.lines) this.linesOn?.removePriceLine(l);
    this.lines = [];
    this.linesOn = null;
  }

  private drawLines(): void {
    this.clearLines();
    if (!this.anchor || !shownAt(this.inst, this.c.tf)) return;
    this.linesOn = this.anchor;
    for (const h of this.result.hlines ?? []) {
      if (!h.color) continue;
      this.lines.push(
        this.anchor.createPriceLine({ price: h.price, color: h.color, lineWidth: lineWidth(h.width), lineStyle: lineStyle(h.style), axisLabelVisible: false, lineVisible: true, title: '' }),
      );
    }
  }

  setInstance(inst: IndicatorInstance): void {
    this.inst = inst;
    this.applyOptions();
  }

  /** Visibility, labels, scale and order, from the instance and the chart's settings. */
  applyOptions(): void {
    const visible = shownAt(this.inst, this.c.tf);
    const { scales } = this.c.settings.get();
    for (const d of this.plots) {
      const p = this.itemOf(d);
      const id = this.scaleId(d.pane);
      const ignore = d.pane === MAIN && scales.scalePriceOnly && id === scales.side;
      d.series.applyOptions({
        visible,
        priceScaleId: id,
        lastValueVisible: scales.indicatorValues && !p?.noScale && !(this.ownAxis && d.pane === this.pane),
        title: scales.indicatorNames && !p?.noScale ? (p && plotName(this.inst.id, p.title)) || this.result.short : '',
        priceLineVisible: p !== undefined && 'trackPrice' in p && Boolean(p.trackPrice),
        autoscaleInfoProvider: (base: () => AutoscaleInfo | null) => (ignore ? null : base()),
        priceFormat: this.priceFormat(d.pane, p),
      } as never);
    }
    this.showSheets();
    this.drawLines();
  }

  private priceFormat(pane: string, own: PlotResult | CandleResult | undefined): Record<string, unknown> {
    const format = own?.format ?? this.result.format;
    if (format === 'volume') return { type: 'volume' };
    if (pane === MAIN && this.result.pane === 'overlay' && own?.precision === undefined && format !== 'percent') {
      return { type: 'custom', minMove: this.c.tick(), formatter: this.c.formatPrice };
    }
    const precision = digitsOf(this.c, own?.precision ?? this.result.precision);
    if (format === 'percent') return { type: 'custom', minMove: 10 ** -precision, formatter: (v: number) => `${v.toFixed(precision)}%` };
    return { type: 'price', precision, minMove: 10 ** -precision };
  }

  /** Its series in one pane, from back to front */
  seriesIn(pane: string): AnySeries[] {
    const own = this.plots.filter((d) => d.pane === pane).map((d) => d.series);
    return this.filler && pane === this.pane ? [this.filler, ...own] : own;
  }

  /** Tooltip of the drawing at the pointer; '' for one without, null when there is none. */
  tipAt = (p: PointerInfo): string | null => this.areaAt(p)?.text ?? null;

  private areaAt(p: PointerInfo): TipArea | null {
    const sheets = p.pane === this.pane ? this.own : p.pane === MAIN ? this.forced : null;
    return sheets && shownAt(this.inst, this.c.tf) ? (sheets.tables.areaAt(p.paneX, p.paneY) ?? sheets.front.areaAt(p.paneX, p.paneY)) : null;
  }

  /** Marks its curves, or takes the marks away. */
  select(on: boolean): void {
    for (const d of this.plots) {
      if (on === (d.marks !== null)) continue;
      d.marks?.attachTo(null);
      d.marks = on ? new Handles(this.c, (i) => (shownAt(this.inst, this.c.tf) ? (this.heightAt(d, i) ?? null) : null)) : null;
      d.marks?.attachTo(d.series);
    }
  }

  /** What a plot has at a display bar */
  private pointAt(d: DrawnPlot, i: number): { value?: number; high?: number; low?: number; close?: number } | undefined {
    const place = this.placement();
    return i < 0 || i >= place.length ? undefined : (this.points(d, { ...place, length: i + 1 }, i)[0] as ReturnType<typeof this.pointAt>);
  }

  private heightAt(d: DrawnPlot, i: number): number | undefined {
    const at = this.pointAt(d, i);
    return at?.value ?? at?.close;
  }

  /** Name of the plot (or drawing) under the pointer. */
  hit(p: PointerInfo): { plot: number; title: string; table?: string; cell?: TipArea['cell'] } | null {
    if (!shownAt(this.inst, this.c.tf) || p.logical === null) return null;
    const area = this.areaAt(p);
    if (area) return { plot: -1, title: '', ...(area.table && { table: area.table, cell: area.cell }) };
    const spacing = this.c.lwc.timeScale().options().barSpacing;
    const tolerance = p.touch ? 14 : 5;
    for (const d of this.plots.slice().reverse()) {
      const item = this.itemOf(d);
      if (!item || d.pane !== p.pane) continue;
      const at = (i: number): ReturnType<typeof this.pointAt> => this.pointAt(d, i);
      const y = (v: number | undefined): number | null => (v === undefined ? null : d.series.priceToCoordinate(v));
      const plot = 'values' in item ? item : null;
      const found = { plot: item.index, title: item.title };
      if (!plot || plot.style === 'columns' || plot.style === 'histogram') {
        const pt = at(Math.round(p.logical));
        const top = y(plot ? pt?.value : pt?.high);
        const base = y(plot ? (plot.histbase ?? 0) : pt?.low);
        if (top !== null && base !== null && p.paneY >= Math.min(top, base) - 2 && p.paneY <= Math.max(top, base) + 2) return found;
      } else if (lineDistance(p.logical, p.paneY, spacing, (i) => y(at(i)?.value)) <= tolerance) return found;
    }
    return null;
  }

  destroy(): void {
    this.clearLines();
    for (const set of [this.own, this.forced]) for (const l of set ? [set.back, set.front, set.tables] : []) l.attachTo(null);
    this.select(false);
    for (const d of this.plots) {
      d.layer?.attachTo(null);
      this.c.lwc.removeSeries(d.series);
    }
    if (this.filler) this.c.lwc.removeSeries(this.filler);
    this.plots = [];
    this.filler = null;
    this.anchor = null;
  }
}
