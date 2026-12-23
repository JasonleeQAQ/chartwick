import { BarSeries, CandlestickSeries, HistogramSeries, LineSeries, type UTCTimestamp } from 'lightweight-charts';
import type { ChartController } from '../chart/controller';
import { lineWidth } from '../chart/theme';
import type { AnySeries } from '../chart/types/registry';
import type { CandleResult, PlotResult } from '../net/types';
import { sourceIndex, type Placement } from './data';

/**
 * A plot's series. All but columns are painted by a layer on it: the series
 * itself is an invisible line, for the scale, the label on it and the crosshair.
 */
export function addPlotSeries(c: ChartController, p: PlotResult, scaleId: string, pane: number): AnySeries {
  const color = p.color || '#2962ff';
  const base = { priceLineVisible: false, priceScaleId: scaleId, color };
  if (p.style === 'columns') return c.lwc.addSeries(HistogramSeries, { ...base, base: p.histbase ?? 0 }, pane) as AnySeries;
  const dots = p.style === 'circles' || p.style === 'cross';
  return c.lwc.addSeries(LineSeries, { ...base, lineWidth: lineWidth(p.width), lineVisible: false, crosshairMarkerVisible: !dots }, pane) as AnySeries;
}

export function addCandleSeries(c: ChartController, p: CandleResult, scaleId: string, pane: number): AnySeries {
  const color = p.color || '#787b86';
  const base = { priceLineVisible: false, priceScaleId: scaleId };
  if (p.style === 'bars') return c.lwc.addSeries(BarSeries, { ...base, upColor: color, downColor: color, thinBars: false }, pane) as AnySeries;
  const wick = p.wickColor || color;
  const border = p.borderColor || color;
  return c.lwc.addSeries(
    CandlestickSeries,
    { ...base, upColor: color, downColor: color, wickUpColor: wick, wickDownColor: wick, borderUpColor: border, borderDownColor: border },
    pane,
  ) as AnySeries;
}

/** Data of a plotcandle() or plotbar() for the display bars from `from` on. */
export function candlePoints(times: readonly number[], p: CandleResult, place: Placement, from = 0): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (times.length === 0 || place.length === 0) return out;
  const off = p.offset ?? 0;
  for (let i = from; i < place.length; i++) {
    const t = place.source(i);
    const k = sourceIndex(times, t);
    const time = place.axis(i) as UTCTimestamp;
    const v = k - off;
    const [open, high, low, close] = [p.o[v], p.h[v], p.l[v], p.c[v]];
    const color = p.colors ? p.colors[v] : p.color;
    if (k < 0 || times[k] !== t || !isNumber(open) || !isNumber(high) || !isNumber(low) || !isNumber(close) || !color) {
      out.push({ time });
      continue;
    }
    const hi = Math.max(open, high, low, close);
    const lo = Math.min(open, high, low, close);
    out.push({
      time,
      open,
      high: hi,
      low: lo,
      close,
      color,
      ...(p.style === 'candles' ? { wickColor: (p.wickColors ? p.wickColors[v] : p.wickColor) || color, borderColor: (p.borderColors ? p.borderColors[v] : p.borderColor) || color } : {}),
    });
  }
  return out;
}

const isNumber = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);
