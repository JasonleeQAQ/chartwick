import { AreaSeries, BarSeries, CandlestickSeries, LineSeries, LineType, type LineWidth, type UTCTimestamp } from 'lightweight-charts';
import { withAlpha } from '../../ui/color';
import { intervalSeconds } from '../../core/time';
import { guessDecimals, formatPrice, shortSymbol } from '../../core/format';
import type { Bar } from '../../net/types';
import { sourceValue } from '../../ui/options';
import type { ChartController } from '../controller';
import type { DataChange } from '../data';
import { MAIN } from '../panes';
import type { PointerInfo } from '../pointer';
import { lineDistance } from '../plugins/series-hit';
import type { CompareLook, CompareState } from '../state';
import type { AnySeries } from '../types/registry';
import type { CompareFeed } from './feed';

const isBars = (l: CompareLook): boolean => l === 'candles' || l === 'bars';

/** The series of one compared symbol. It only ever has points at the chart's own bars. */
export class CompareView {
  readonly series: AnySeries;
  readonly look: CompareLook;
  /** Display index of the last point given to the series */
  private lastPoint = -1;
  private count = 0;

  constructor(
    private readonly c: ChartController,
    private readonly feed: CompareFeed,
    private state: Required<CompareState>,
    readonly pane: string,
  ) {
    this.look = state.type;
    const def = { line: LineSeries, step: LineSeries, area: AreaSeries, candles: CandlestickSeries, bars: BarSeries }[this.look];
    this.series = c.lwc.addSeries(def, this.options() as never, c.panes.index(pane)) as unknown as AnySeries;
  }

  private scaleId(): string {
    const { scale, axis, key } = this.state;
    return this.c.scales.idOf(scale, axis, key);
  }

  decimals(): number {
    return this.feed.info?.decimals ?? guessDecimals(this.feed.bars.last?.close ?? 1);
  }

  format = (v: number): string => formatPrice(v, this.decimals());

  shown(): boolean {
    return this.state.visible;
  }

  private options(): Record<string, unknown> {
    const s = this.state;
    const { scales } = this.c.settings.get();
    const width = s.width as LineWidth;
    const decimals = this.decimals();
    const looks: Record<CompareLook, Record<string, unknown>> = {
      line: { color: s.color, lineWidth: width, lineType: LineType.Simple },
      step: { color: s.color, lineWidth: width, lineType: LineType.WithSteps },
      area: { lineColor: s.color, topColor: withAlpha(s.color, 0.28), bottomColor: withAlpha(s.color, 0.02), lineWidth: width },
      candles: { upColor: s.up, downColor: s.down, borderUpColor: s.up, borderDownColor: s.down, wickUpColor: s.up, wickDownColor: s.down },
      bars: { upColor: s.up, downColor: s.down },
    };
    return {
      ...looks[this.look],
      visible: s.visible,
      priceScaleId: this.scaleId(),
      priceLineVisible: false,
      // An axis of its own shows it there.
      lastValueVisible: scales.lastPrice && !this.state.axis,
      title: scales.indicatorNames ? shortSymbol(s.symbol) : '',
      priceFormat: { type: 'custom', minMove: this.feed.info?.tick || 10 ** -decimals, formatter: this.format },
    };
  }

  /** Same symbol, type and pane; anything else needs a new view. */
  update(state: Required<CompareState>): void {
    const { source } = this.state;
    this.state = state;
    this.restyle();
    if (source !== state.source) this.setData();
  }

  restyle(): void {
    this.series.applyOptions(this.options() as never);
    if (this.state.scale !== 'none' || this.state.axis) return;
    const { marginTop, marginBottom } = this.c.settings.get().canvas;
    this.c.lwc.priceScale(this.scaleId(), this.c.panes.index(this.pane)).applyOptions({
      scaleMargins: this.pane === MAIN ? { top: marginTop / 100, bottom: marginBottom / 100 } : { top: 0.1, bottom: 0.08 },
    });
  }

  /** What a price of the pane's main scale is on this symbol's own. */
  priceAt(price: number): number | undefined {
    const y = this.c.panes.priceToY(this.pane, price);
    const v = y === null ? null : this.series.coordinateToPrice(y);
    return v === null ? this.last()?.close : Number(v.toFixed(this.decimals()));
  }

  /** The compared symbol's bar at a display bar of the chart */
  barAt(i: number): Bar | undefined {
    const b = this.c.data.bars[i];
    if (!b) return undefined;
    const { bars } = this.feed;
    const at = bars.indexFor(b.srcTo);
    return this.known(at) ? bars.at(at) : undefined;
  }

  /** The feed has bars up to today; a replay sees those that have ended by its time. */
  private known(at: number): boolean {
    const now = this.c.replay?.time;
    const b = this.feed.bars.at(at);
    if (now === undefined || !b) return true;
    return Math.min(this.feed.bars.at(at + 1)?.time ?? Infinity, b.time + intervalSeconds(this.c.tf)) <= now;
  }

  last(): Bar | undefined {
    if (!this.c.replay) return this.feed.bars.last;
    for (let i = this.c.data.length - 1, k = 0; i >= 0 && k < 5; i--, k++) {
      const b = this.barAt(i);
      if (b) return b;
    }
    return undefined;
  }

  valueAt(i: number): number | null {
    const b = this.barAt(i);
    return b ? sourceValue(b, isBars(this.look) ? 'close' : this.state.source) : null;
  }

  private point(i: number): Record<string, unknown> | null {
    const b = this.barAt(i);
    if (!b) return null;
    const time = this.c.data.axis[i] as UTCTimestamp;
    return isBars(this.look) ? { time, open: b.open, high: b.high, low: b.low, close: b.close } : { time, value: sourceValue(b, this.state.source) };
  }

  setData(): void {
    const out: Array<Record<string, unknown>> = [];
    this.count = this.c.data.length;
    this.lastPoint = -1;
    for (let i = 0; i < this.count; i++) {
      const p = this.point(i);
      if (!p) continue;
      out.push(p);
      this.lastPoint = i;
    }
    this.series.setData(out as never);
  }

  /** Bars of the chart changed. */
  follow(ch: DataChange): void {
    const n = this.c.data.length;
    if ((ch.reason !== 'live' && ch.reason !== 'newer') || n < this.count || this.count - ch.from > 3 || n - ch.from > 200) return this.setData();
    this.tail(ch.from);
  }

  /** Redraws the points from one display bar on. */
  tail(from: number): void {
    const n = this.c.data.length;
    if (n < this.count) return this.setData();
    for (let i = Math.max(from, 0); i < n; i++) {
      const p = this.point(i);
      // A point that is gone cannot be taken back one by one.
      if (!p && i <= this.lastPoint) return this.setData();
      if (!p) continue;
      this.series.update(p as never, i < this.lastPoint);
      this.lastPoint = Math.max(this.lastPoint, i);
    }
    this.count = n;
  }

  hit(p: PointerInfo): boolean {
    if (!this.shown() || p.logical === null) return false;
    const y = (v: number): number | null => this.series.priceToCoordinate(v);
    const tolerance = p.touch ? 14 : 5;
    if (!isBars(this.look)) {
      const at = (i: number): number | null => {
        const v = this.valueAt(i);
        return v === null ? null : y(v);
      };
      return lineDistance(p.logical, p.paneY, this.c.lwc.timeScale().options().barSpacing, at) <= tolerance;
    }
    const b = this.barAt(Math.round(p.logical));
    const hi = b ? y(b.high) : null;
    const lo = b ? y(b.low) : null;
    return hi !== null && lo !== null && p.paneY >= Math.min(hi, lo) - tolerance && p.paneY <= Math.max(hi, lo) + tolerance;
  }

  destroy(): void {
    this.c.lwc.removeSeries(this.series);
  }
}
