import { toHex } from './color';

function hsl(h: number, s: number, l: number): string {
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return toHex({ r: f(0), g: f(8), b: f(4), a: 1 });
}

const HUES = [354, 28, 48, 140, 172, 190, 224, 262, 290, 330];

/** Rows of ten: greys, the pure hues, then tints and shades of them. */
export const PALETTE: readonly string[][] = [
  Array.from({ length: 10 }, (_, i) => hsl(224, 0.06, 1 - i / 9)),
  ['#f23645', '#ff9800', '#ffd93b', '#4caf50', '#089981', '#00bcd4', '#2962ff', '#673ab7', '#9c27b0', '#e91e63'],
  ...[0.88, 0.78, 0.66, 0.42, 0.3, 0.2].map((l) => HUES.map((x) => hsl(x, 0.72, l))),
];
