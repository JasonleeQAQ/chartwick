import { t } from '../core/i18n';
import type { Bar, Theme } from '../net/types';
import type { Anchor, Drawing } from './model';
import type { Pt } from './geometry';
import type { Measure } from './shapes';
import type { ProfileBar } from '../chart/profile/engine';
import type { Market } from './trading-days';

/** Bars for volume by price, finer than those of the chart where the server has them. */
export interface VolumeSource {
  /** Grows when better bars have come */
  readonly version: number;
  /** Bars for a drawing that open in [from, to) */
  get(d: Pick<Drawing, 'id' | 'points'>, from: number, to: number): readonly ProfileBar[];
  /** Why there can be no profile, in words; '' when there can be */
  problem(): string;
}

/** The bars before the loaded ones */
export interface OlderBars {
  /** Are the bars back to this time there? When not, asking has them fetched, and the drawing is asked again; 'far': there are none of this interval, or too many. */
  back(t: number): 'there' | 'coming' | 'far';
}

/** All a tool may know about the pane it is drawn in. Coordinates are CSS pixels inside the pane. */
export interface GeoCtx {
  w: number;
  h: number;
  theme: Theme;
  /** Theme colours, for text and labels without a colour of their own */
  textColor: string;
  bgColor: string;
  /** Pixels per bar */
  spacing: number;
  tick: number;
  log: boolean;
  /** Loaded bars; logical index = array index */
  bars: readonly Bar[];
  /** Centre of the bar that holds this time */
  x(t: number): number;
  /** Exact place between two bars (hand-drawn lines) */
  xf(t: number): number;
  y(p: number): number;
  /** Whole logical index of a time, also outside the loaded bars */
  index(t: number): number;
  timeAt(index: number): number;
  /** Time of the bar nearest to x */
  t(x: number): number;
  /** Exact time at x */
  tf(x: number): number;
  p(y: number): number;
  price(p: number): string;
  time(t: number): string;
  /** Selected, hovered or being drawn: some tools then show more */
  active: boolean;
  measure: Measure;
  /** Changes with the bars, for results a tool keeps */
  version: number;
  volume?: VolumeSource;
  older?: OlderBars;
  /** Trading days of the symbol and the size of its options */
  market?: Market;
}

export const toPt = (ctx: GeoCtx, a: Anchor): Pt => ({ x: ctx.x(a.t), y: ctx.y(a.p) });
export const toAnchor = (ctx: GeoCtx, p: Pt): Anchor => ({ t: ctx.t(p.x), p: ctx.p(p.y) });

/**
 * What to say instead of a figure that counts from a time whose bars are not loaded; null when they are.
 * Counted from the first loaded bar it would look right and be wrong.
 */
export function lacking(ctx: GeoCtx, from: number): string | null {
  const state = ctx.older?.back(from) ?? 'there';
  return state === 'there' ? null : t(state === 'coming' ? 'dr.older.coming' : 'dr.older.far');
}

/** Bars from one time to another, both included, in ascending order. */
export function barsBetween(ctx: GeoCtx, t1: number, t2: number): { from: number; to: number; bars: readonly Bar[] } {
  const [a, b] = [ctx.index(t1), ctx.index(t2)].sort((p, q) => p - q);
  const from = Math.max(0, a);
  const to = Math.min(ctx.bars.length - 1, b);
  return { from, to, bars: to >= from ? ctx.bars.slice(from, to + 1) : [] };
}

let canvas: CanvasRenderingContext2D | null | undefined;
let lastFont = '';
const widths = new Map<string, number>();

/** Text width in CSS pixels, remembered per font and text. */
export const measureText: Measure = (text, font) => {
  const key = `${font}\n${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    if (canvas === undefined) canvas = document.createElement('canvas').getContext('2d');
    if (!canvas) return estimate(text, font);
    if (font !== lastFont) canvas.font = lastFont = font;
    w = canvas.measureText(text).width;
    if (widths.size > 5000) widths.clear();
    widths.set(key, w);
  }
  return w;
};

/** Good enough where there is no canvas (tests). */
export function estimate(text: string, font: string): number {
  const size = Number(/([\d.]+)px/.exec(font)?.[1] ?? 12);
  let w = 0;
  for (const ch of text) w += ch > '\u2e80' ? size : size * 0.55;
  return w;
}
