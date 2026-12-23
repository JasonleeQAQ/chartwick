import { FONT } from '../theme';
import type { LevelStyle } from './draw';
import type { Extend, LayerItem, LayerLook } from './layer';

/** Prices of a profile that go on as lines. */
export type Level = 'poc' | 'vah' | 'val' | 'single' | 'poorHigh' | 'poorLow';

export interface LevelLine {
  level: Level;
  /** The same twice for a price, two prices for single prints */
  low: number;
  high: number;
  style: LevelStyle;
  extend: Extend;
}

/** The levels of a profile that are drawn, the most important first. */
export function levelsOf(item: LayerItem, look: LayerLook): LevelLine[] {
  const p = item.volume ?? item.tpo;
  const s = item.volume ? look.volume : look.tpo;
  if (!p || !s) return [];
  const out: LevelLine[] = [];
  const add = (level: Level, low: number, high: number, style: LevelStyle | undefined, extend: Extend = 'none'): void => {
    if (style?.show) out.push({ level, low, high, style, extend });
  };
  add('poc', p.poc, p.poc, s.poc, look.extendPoc);
  add('vah', p.vah, p.vah, s.vah, look.extendVa);
  add('val', p.val, p.val, s.val, look.extendVa);
  if (!item.tpo) return out;
  if (item.tpo.poorHigh) add('poorHigh', item.tpo.top, item.tpo.top, look.poor, look.extendPoor);
  if (item.tpo.poorLow) add('poorLow', item.tpo.bottom, item.tpo.bottom, look.poor, look.extendPoor);
  if (look.extendSingles !== 'none') for (const z of item.tpo.singles) add('single', z.low, z.high, look.singles, look.extendSingles);
  return out;
}

interface BarList {
  bars: ReadonlyArray<{ low: number; high: number }>;
  indexAt(sec: number): number;
}

/** Finds the first bar that trades at a level after its profile was over, and remembers how far it has looked. */
export class Touches {
  private readonly known = new Map<string, { at: number; seen: number }>();

  constructor(private readonly data: BarList) {}

  /** The bars are other ones, or have other places. */
  reset(): void {
    this.known.clear();
  }

  /** Index of the bar; -1 while there is none. */
  find(after: number, low: number, high: number): number {
    const key = `${after}|${low}|${high}`;
    const { bars } = this.data;
    let k = this.known.get(key);
    if (!k) {
      if (this.known.size > 4000) this.known.clear();
      this.known.set(key, (k = { at: -1, seen: this.data.indexAt(after) + 1 }));
    }
    if (k.at >= 0) return k.at;
    for (let i = k.seen; i < bars.length; i++) {
      if (bars[i].low > high || bars[i].high < low) continue;
      k.at = i;
      return i;
    }
    // The newest bar is not over: it may still get there.
    k.seen = Math.max(k.seen, bars.length - 1);
    return -1;
  }
}

export interface Label {
  text: string;
  color: string;
  /** Ends of the line it belongs to, and where it lies, in CSS pixels */
  from: number;
  to: number;
  y: number;
}

export interface PlacedLabel {
  label: Label;
  x: number;
  top: number;
  width: number;
}

export const LABEL_HEIGHT = 15;
/** More are of no use to anyone. */
const MOST_LABELS = 60;

/**
 * Puts each label at the right end of its line; one that would cover another moves to the left along its line, and
 * is left out where the line has no room for it. The first ones come first.
 */
export function placeLabels(labels: readonly Label[], width: number, height: number, measure: (text: string) => number): PlacedLabel[] {
  const out: PlacedLabel[] = [];
  for (const label of labels) {
    if (out.length >= MOST_LABELS) break;
    if (label.y < 0 || label.y > height) continue;
    const w = measure(label.text) + 8;
    const top = Math.max(0, Math.min(height - LABEL_HEIGHT, label.y - LABEL_HEIGHT / 2));
    const from = Math.max(0, label.from);
    let x = Math.min(width, label.to) - w - 2;
    const near = out.filter((p) => Math.abs(p.top - top) < LABEL_HEIGHT);
    for (let moved = true; moved && x >= from; ) {
      moved = false;
      for (const p of near) {
        if (x >= p.x + p.width || x + w <= p.x) continue;
        x = p.x - w - 2;
        moved = true;
      }
    }
    if (x >= from) out.push({ label, x, top, width: w });
  }
  return out;
}

const widths = new Map<string, number>();
const LABEL_FONT = 10.5;

export function drawLabels(ctx: CanvasRenderingContext2D, labels: readonly Label[], width: number, height: number, hpr: number, vpr: number, background: string): void {
  if (labels.length === 0) return;
  ctx.font = `${LABEL_FONT * vpr}px ${FONT}`;
  const measure = (text: string): number => {
    const key = `${vpr}|${text}`;
    let w = widths.get(key);
    if (w === undefined) {
      if (widths.size > 2000) widths.clear();
      widths.set(key, (w = ctx.measureText(text).width / vpr));
    }
    return w;
  };
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const { label, x, top, width: w } of placeLabels(labels, width, height, measure)) {
    ctx.fillStyle = background;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(Math.round(x * hpr), Math.round(top * vpr), Math.round(w * hpr), Math.round(LABEL_HEIGHT * vpr));
    ctx.globalAlpha = 1;
    ctx.fillStyle = label.color;
    ctx.fillText(label.text, (x + 4) * hpr, (top + LABEL_HEIGHT / 2 + 0.5) * vpr);
  }
}
