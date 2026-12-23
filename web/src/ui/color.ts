export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Reads #rgb, #rrggbb, #rrggbbaa and rgb()/rgba(). */
export function parseColor(s: string): Rgba | null {
  const v = s.trim();
  let m = /^#([0-9a-f]{3})$/i.exec(v);
  if (m) {
    const [r, g, b] = Array.from(m[1], (c) => parseInt(c + c, 16));
    return { r, g, b, a: 1 };
  }
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(v);
  if (m) {
    const n = parseInt(m[1], 16);
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%?))?\s*\)$/i.exec(v);
  if (!m) return null;
  const a = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
  return { r: +m[1], g: +m[2], b: +m[3], a: Math.max(0, Math.min(1, a)) };
}

export const toHex = ({ r, g, b }: Rgba): string =>
  `#${[r, g, b].map((n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')).join('')}`;

/** '#rrggbb' when opaque, else 'rgba(…)'. */
export function toCss(c: Rgba): string {
  if (c.a >= 1) return toHex(c);
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${Number(c.a.toFixed(3))})`;
}

const alphaCache = new Map<string, string>();

/** The colour with its opacity replaced. Unknown formats come back unchanged. */
export function withAlpha(color: string, a: number): string {
  const key = `${color}|${a}`;
  let out = alphaCache.get(key);
  if (out === undefined) {
    const c = parseColor(color);
    out = c ? toCss({ ...c, a }) : color;
    if (alphaCache.size > 2000) alphaCache.clear();
    alphaCache.set(key, out);
  }
  return out;
}

/** Black or white, whichever reads better on the colour. */
export function contrastText(color: string): string {
  const c = parseColor(color);
  if (!c) return '#ffffff';
  return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b > 160 ? '#131722' : '#ffffff';
}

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
