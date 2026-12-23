import type { ScaleMode } from '../state';

/** What a height of a scale is worth, in the numbers its axis shows, and the way back. */
export interface Reading {
  height: number;
  at(y: number): number | null;
  y(value: number): number | null;
  text(value: number): string;
}

export interface Tick {
  y: number;
  text: string;
}

/** 1, 2 or 5 times a power of ten, not less than `least`. */
export function niceStep(least: number): number {
  const power = 10 ** Math.floor(Math.log10(least));
  return [1, 2, 5, 10].map((n) => n * power).find((s) => s >= least * (1 - 1e-9)) ?? 10 * power;
}

/** Round numbers at least `gap` pixels apart, from top to bottom; the first and last half line stay free. */
export function ticksOf(r: Reading, gap: number, log = false): Tick[] {
  const edge = gap / 4;
  const [top, bottom] = [r.at(edge), r.at(r.height - edge)];
  if (top === null || bottom === null || top === bottom || !Number.isFinite(top - bottom)) return [];
  const values = log ? unevenValues(r, gap) : evenValues(Math.min(top, bottom), Math.max(top, bottom), niceStep((Math.abs(top - bottom) / r.height) * gap));
  const out: Tick[] = [];
  const texts = new Set<string>();
  for (const v of values) {
    const y = r.y(v);
    const text = r.text(v);
    // A range narrower than the last digit would show the same number several times.
    if (y === null || y < edge || y > r.height - edge || texts.has(text)) continue;
    texts.add(text);
    out.push({ y, text });
  }
  return out.sort((a, b) => a.y - b.y);
}

function evenValues(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  for (let n = Math.ceil(from / step - 1e-9); n * step <= to + step * 1e-9 && out.length < 200; n++) out.push(n * step);
  return out;
}

/** On a logarithmic scale the steps grow with the price. */
function unevenValues(r: Reading, gap: number): number[] {
  const out: number[] = [];
  let last = -Infinity;
  for (let y = gap / 2; y < r.height && out.length < 200; y += gap / 4) {
    const [a, b] = [r.at(y), r.at(y + gap / 2)];
    if (a === null || b === null || a === b) continue;
    const step = niceStep(Math.abs(a - b));
    const v = Math.round(a / step) * step;
    const at = r.y(v);
    if (at === null || at - last < gap * 0.8) continue;
    last = at;
    out.push(v);
  }
  return out;
}

/** Range of a scale after its axis was dragged from one height to another, as the library does it for its own. */
export function stretched(range: { from: number; to: number }, height: number, start: number, now: number): { from: number; to: number } {
  const extra = (height - 1) * 0.2;
  const by = Math.max(0.1, (height - start + extra) / (Math.max(0, height - now) + extra));
  const mid = (range.from + range.to) / 2;
  const half = ((range.to - range.from) / 2) * by;
  return { from: mid - half, to: mid + half };
}

/**
 * In percent and from 100 the library counts from a price it does not tell. Between the margins lies
 * the visible range, which it tells in the same unit: that gives the price.
 */
export function baseOf(mode: ScaleMode, range: { from: number; to: number }, prices: { from: number; to: number }): number | null {
  const share = (range.to - range.from) / 100;
  const base = (prices.to - prices.from) / share;
  return (mode === 'percent' || mode === 'indexed') && Number.isFinite(base) && base !== 0 ? base : null;
}
