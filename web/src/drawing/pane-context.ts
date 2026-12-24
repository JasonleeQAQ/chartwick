import type { ChartController } from '../chart/controller';
import { MAIN } from '../chart/panes';
import { formatPrice } from '../core/format';
import { measureText, type GeoCtx, type VolumeSource } from './context';
import { marketOf } from './trading-days';

/** What must be the same for shapes computed earlier to be right still. */
export interface ViewState {
  x0: number;
  spacing: number;
  ya: number;
  yb: number;
  w: number;
  h: number;
  version: number;
  theme: string;
}

export const sameView = (a: ViewState, b: ViewState): boolean =>
  a.x0 === b.x0 && a.spacing === b.spacing && a.ya === b.ya && a.yb === b.yb && a.w === b.w && a.h === b.h && a.version === b.version && a.theme === b.theme;

/** Where a pane stands now; null while it has no bars or no scale. Asked for several times per frame. */
export function paneView(c: ChartController, pane: string, version = 0): ViewState | null {
  const rect = c.panes.rect(pane);
  const x0 = c.time.logicalToX(0);
  const x1 = c.time.logicalToX(1);
  // On the scale of the symbol before they would lie at prices they do not have.
  if (!rect || c.stale || c.data.length === 0 || x0 === null || x1 === null) return null;
  const probe = c.data.last?.close || 1;
  const y = (p: number): number => c.panes.priceToY(pane, p) ?? NaN;
  const { textColor, color } = c.settings.get().canvas;
  return { x0, spacing: x1 - x0, ya: y(probe), yb: y(probe * 1.1 + 1), w: rect.width, h: rect.height, version, theme: `${c.theme}${textColor}${color}` };
}

const written = new WeakMap<ChartController, { probe: string; texts: Map<number, string> }>();
/** Price labels stay the same while the chart scrolls; writing them anew cost more than drawing them. */
function priceWriter(c: ChartController): (p: number) => string {
  const probe = c.formatPrice(1234.56789012);
  let known = written.get(c);
  if (known?.probe !== probe) written.set(c, (known = { probe, texts: new Map() }));
  const { texts } = known;
  return (p) => {
    let s = texts.get(p);
    if (s === undefined) {
      if (texts.size > 5000) texts.clear();
      texts.set(p, (s = c.formatPrice(p)));
    }
    return s;
  };
}

/** Everything a tool needs to compute its shapes in that view. */
export function paneContext(c: ChartController, pane: string, { x0, spacing, w, h, version }: ViewState, volume?: VolumeSource): GeoCtx {
  const { data, time } = c;
  const n = data.length;
  const { bars } = data;
  const [first, last] = [bars[0].time, bars[n - 1].time];
  const step = time.spacing();
  const pal = c.palette();
  const custom = c.settings.get().canvas;
  const index = (t: number): number => {
    // Beyond the bars whole steps; the small allowance absorbs times rounded to seconds.
    if (t >= last) return n - 1 + Math.floor((t - last) / step + 0.02);
    if (t < first) return Math.floor((t - first) / step + 0.02);
    return data.indexAt(t);
  };
  const timeAt = (i: number): number => bars[i]?.srcFrom ?? time.logicalToTime(i) ?? 0;
  const { panes } = c;
  const y = (p: number): number => panes.priceToY(pane, p) ?? NaN;
  const mode = c.scales.get(pane).mode ?? 'normal';
  return {
    w,
    h,
    theme: c.theme,
    textColor: custom.textColor || pal.text,
    bgColor: custom.color || pal.bg,
    spacing,
    tick: pane === MAIN ? c.tick() : 0,
    log: mode === 'log',
    bars,
    index,
    timeAt,
    x: (t) => x0 + index(t) * spacing,
    xf: (t) => x0 + (time.timeToLogical(t) ?? 0) * spacing,
    t: (x) => timeAt(Math.round((x - x0) / spacing)),
    tf: (x) => time.logicalToTime((x - x0) / spacing) ?? 0,
    y,
    p: (v) => panes.yToPrice(pane, v) ?? NaN,
    price: pane === MAIN ? priceWriter(c) : (p) => formatPrice(p),
    time: (t) => c.formatTime(t),
    active: false,
    measure: measureText,
    version,
    volume,
    market: marketOf(c.info),
  };
}

/** How a price reads on the axis of a percent or indexed scale, where it is measured from the first bar in sight; null on other scales. */
export function axisPrice(c: ChartController, pane: string, price: number): string | null {
  const { mode } = c.scales.get(pane);
  if (pane !== MAIN || (mode !== 'percent' && mode !== 'indexed')) return null;
  const first = c.lwc.timeScale().getVisibleLogicalRange()?.from;
  const base = first === undefined ? undefined : c.data.bars[Math.max(0, Math.floor(first))]?.close;
  if (!base) return null;
  const v = ((price - base) / Math.abs(base)) * 100 + (mode === 'indexed' ? 100 : 0);
  return `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}${mode === 'percent' ? '%' : ''}`;
}
