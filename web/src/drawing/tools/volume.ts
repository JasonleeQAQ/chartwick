import { t } from '../../core/i18n';
import type { Bar } from '../../net/types';
import { withAlpha } from '../../ui/color';
import type { OptionSpec } from '../../ui/options';
import { lacking, toPt, type GeoCtx } from '../context';
import type { Pt } from '../geometry';
import type { Drawing } from '../model';
import { defineTools, strokeOf, styleOf, type Style } from '../registry';
import { poly, text, unknown, type Shape } from '../shapes';
import { BLUE, GREEN, lineDefaults, lineProps } from '../style';

const SOURCES = {
  open: (b: Bar) => b.open,
  high: (b: Bar) => b.high,
  low: (b: Bar) => b.low,
  close: (b: Bar) => b.close,
  hl2: (b: Bar) => (b.high + b.low) / 2,
  hlc3: (b: Bar) => (b.high + b.low + b.close) / 3,
  ohlc4: (b: Bar) => (b.open + b.high + b.low + b.close) / 4,
};
export type VwapSource = keyof typeof SOURCES;

export interface Vwap {
  value: Float64Array;
  dev: Float64Array;
}

/** Volume-weighted average price from bar `from` on, with the volume-weighted standard deviation. NaN before the first volume. */
export function vwap(bars: readonly Bar[], from: number, source: VwapSource): Vwap {
  const n = Math.max(0, bars.length - from);
  const value = new Float64Array(n);
  const dev = new Float64Array(n);
  const src = SOURCES[source];
  let vol = 0;
  let mean = 0;
  let spread = 0;
  for (let i = 0; i < n; i++) {
    const b = bars[from + i];
    if (b.volume > 0) {
      // Running mean and variance: sums of squared prices would lose digits on long ranges.
      vol += b.volume;
      const d = src(b) - mean;
      mean += (d * b.volume) / vol;
      spread += b.volume * d * (src(b) - mean);
    }
    value[i] = vol > 0 ? mean : NaN;
    dev[i] = vol > 0 ? Math.sqrt(Math.max(0, spread / vol)) : NaN;
  }
  return { value, dev };
}

/** The last result per drawing: panning asks for the same numbers sixty times a second. */
const cache = new Map<string, { key: string; bars: readonly Bar[]; v: Vwap }>();
const MAX_CACHE = 50;

function cached(d: Drawing, ctx: GeoCtx, from: number, source: VwapSource): Vwap {
  const last = ctx.bars[ctx.bars.length - 1];
  const key = `${from}|${source}|${ctx.bars.length}|${last.time}|${last.high}|${last.low}|${last.close}|${last.volume}`;
  const old = cache.get(d.id);
  if (old && old.key === key && old.bars === ctx.bars) return old.v;
  const v = vwap(ctx.bars, from, source);
  cache.delete(d.id);
  cache.set(d.id, { key, bars: ctx.bars, v });
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value ?? '');
  return v;
}

export interface VwapStyle extends Style {
  source: VwapSource;
  bandMode: 'dev' | 'percent';
  opacity: number;
  bands: Record<string, { on: boolean; k: number; c: string }>;
}

function shapes(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = styleOf<VwapStyle>(d);
  const from = Math.max(0, ctx.index(d.points[0].t));
  const at = toPt(ctx, d.points[0]);
  const note = (key: string): Shape[] => [text(at.x, at.y, t(key), s.fontSize, s.color, { h: 'left', v: 'bottom' })];
  if (from >= ctx.bars.length) return note('dr.noBars');
  const lack = lacking(ctx, d.points[0].t);
  if (lack) return [unknown(lack, at, s, ctx)];
  const v = cached(d, ctx, from, s.source);
  const x0 = ctx.x(ctx.timeAt(from));
  const first = Math.max(0, Math.floor((-20 - x0) / ctx.spacing));
  const last = Math.min(v.value.length - 1, Math.ceil((ctx.w + 20 - x0) / ctx.spacing));
  const curve = (k: number): Pt[] => {
    const pts: Pt[] = [];
    for (let i = first; i <= last; i++) {
      const mean = v.value[i];
      if (!Number.isFinite(mean)) continue;
      const y = ctx.y(mean + (s.bandMode === 'percent' ? (mean * k) / 100 : v.dev[i] * k));
      if (Number.isFinite(y)) pts.push({ x: x0 + i * ctx.spacing, y });
    }
    return pts;
  };
  const middle = curve(0);
  if (middle.length === 0) return Number.isFinite(v.value[v.value.length - 1]) ? [] : note('dr.noVolume');
  const fills: Shape[] = [];
  const lines: Shape[] = [];
  for (const b of Object.values(s.bands)) {
    if (!b.on || !(b.k > 0)) continue;
    const [up, down] = [curve(b.k), curve(-b.k)];
    if (s.fill) fills.push(poly([...up, ...down.slice().reverse()], { fill: withAlpha(b.c, s.opacity / 100), closed: true, hit: false }));
    lines.push(poly(up, { stroke: { color: b.c, width: 1 }, part: `band:${b.k}` }), poly(down, { stroke: { color: b.c, width: 1 }, part: `band:${b.k}` }));
  }
  return [...fills, ...lines, poly(middle, { stroke: strokeOf(s), part: 'vwap' })];
}

const BANDS = { b0: { on: true, k: 1, c: GREEN }, b1: { on: false, k: 2, c: '#808000' }, b2: { on: false, k: 3, c: '#00897b' } };

defineTools({
  id: 'avwap',
  title: 'tool.avwap',
  icon: 'draw-avwap',
  group: 'forecast',
  section: 'dr.section.volume',
  points: 1,
  reanchor: true,
  defaults: { ...lineDefaults(BLUE, 2), source: 'hlc3', bandMode: 'dev', bands: BANDS, fill: true, opacity: 5, fontSize: 12 },
  props: [
    { key: 'source', label: 'dr.priceSource', kind: 'select', choices: Object.keys(SOURCES).map((v) => ({ value: v, label: `dr.src.${v}` })) },
    ...lineProps,
    { key: 'bandMode', label: 'dr.bandMode', kind: 'select', choices: ['dev', 'percent'].map((v) => ({ value: v, label: `dr.bandMode.${v}` })) },
    ...Object.keys(BANDS).flatMap((id): OptionSpec[] => [
      { key: `bands.${id}.on`, label: 'dr.band', kind: 'bool' },
      { key: `bands.${id}.k`, label: 'dr.level.value', kind: 'number', step: 0.1, min: 0, inline: true },
      { key: `bands.${id}.c`, label: 'dr.color', kind: 'color', opacity: true, inline: true },
    ]),
    { key: 'fill', label: 'dr.background', kind: 'bool' },
    { key: 'opacity', label: 'dr.opacity', kind: 'range', min: 0, max: 100, inline: true, when: (v) => v.fill === true },
  ],
  geometry: shapes,
});
