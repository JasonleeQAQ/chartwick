import type { Theme } from '../../net/types';
import { isDepth, isRise, type Heat, type HeatColor } from './state';

type Rgb = readonly [number, number, number];
interface Poles {
  low: Rgb;
  mid: Rgb;
  high: Rgb;
}

const MID: Record<Theme, Rgb> = { dark: [58, 63, 77], light: [205, 209, 220] };
const POLES: Record<Heat['palette'], Record<Theme, Omit<Poles, 'mid'>>> = {
  classic: { dark: { low: [226, 48, 66], high: [8, 148, 122] }, light: { low: [226, 48, 66], high: [8, 140, 116] } },
  safe: { dark: { low: [214, 106, 0], high: [44, 118, 236] }, light: { low: [214, 106, 0], high: [34, 104, 222] } },
  mono: { dark: { low: [22, 26, 40], high: [122, 158, 255] }, light: { low: [240, 243, 252], high: [28, 62, 168] } },
};

const mix = (a: Rgb, b: Rgb, k: number): Rgb => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * k)) as unknown as Rgb;

/** The colour of a value; `span` is the one that gets the full colour, and so do all beyond it. */
export function colorOf(v: number | undefined, span: number, palette: Heat['palette'], theme: Theme): Rgb | null {
  if (v === undefined || !Number.isFinite(v)) return null;
  const { low, high } = POLES[palette][theme];
  const k = Math.max(-1, Math.min(1, v / span));
  return mix(MID[theme], k < 0 ? low : high, Math.abs(k));
}

export const css = (c: Rgb): string => `rgb(${c.join(', ')})`;

/** Relative luminance as WCAG 2 has it */
function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const DARK: Rgb = [15, 18, 28];
const contrast = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** White as long as it can be read well */
export const textOn = (c: Rgb): string => (contrast(luminance(c), 1) >= 3.6 || contrast(luminance(c), 1) >= contrast(luminance(c), luminance(DARK)) ? '#ffffff' : css(DARK));
export const textContrast = (c: Rgb): number => contrast(luminance(c), textOn(c) === '#ffffff' ? 1 : luminance(DARK));

/** The step of the legend a value belongs to, the nearest one; -1 for none */
export function stepOf(v: number | undefined, steps: readonly number[]): number {
  if (v === undefined || !Number.isFinite(v)) return -1;
  return steps.reduce((best, s, i) => (Math.abs(v - s) < Math.abs(v - steps[best]) ? i : best), 0);
}

/** Values under the steps of the legend */
export function legendSteps(span: number, by: HeatColor): number[] {
  if (isRise(by)) return [0, span / 2, span];
  if (isDepth(by)) return [-span, -span / 2, 0];
  return [-span, (-span * 2) / 3, -span / 3, 0, span / 3, (span * 2) / 3, span];
}
