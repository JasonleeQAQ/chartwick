import type { IndicatorRunResult } from '../net/types';

/** The user's look of one plot, fill, level … in place of the script's. */
export interface ItemStyle {
  visible?: boolean;
  color?: string;
  /** Of a plot with several colours: the script's colour and what it is to be */
  colors?: Record<string, string>;
  width?: number;
  style?: string;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  trackPrice?: boolean;
  /** Of a level */
  price?: number;
}

/** Kinds of drawing objects, shown or hidden together. */
export const OBJECT_KINDS = ['lines', 'labels', 'boxes', 'tables', 'linefills', 'polylines'] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

export interface IndicatorStyles {
  /** By item: `plot:0`, `candle:1`, `shape:0`, `hline:0`, `fill:0`, `bg:0`, `barcolor:0`, or a kind of object */
  items?: Record<string, ItemStyle>;
  /** Digits after the point; missing: the script's */
  precision?: number;
  /** false: no labels on the price scale, no values, no inputs in the status line */
  scaleLabels?: boolean;
  statusValues?: boolean;
  statusInputs?: boolean;
}

const swap = <T extends string | null | undefined>(c: T, s: ItemStyle): T => ((c && s.colors?.[c]) || c) as T;

function recolor(colors: Array<string | null> | undefined, s: ItemStyle): Array<string | null> | undefined {
  return colors && s.colors ? colors.map((c) => swap(c, s)) : colors;
}

/** The result as the user wants to see it. What it leaves alone keeps its identity. */
export function styled(res: IndicatorRunResult, styles: IndicatorStyles | undefined): IndicatorRunResult {
  if (!styles) return res;
  const items = styles.items ?? {};
  const out: IndicatorRunResult = { ...res };
  if (styles.precision !== undefined) {
    out.precision = styles.precision;
    if (out.format !== 'volume') out.format = 'price';
  }
  const map = <T extends { index?: number }>(list: T[] | undefined, kind: string, fn: (x: T, s: ItemStyle) => T | null): T[] | undefined =>
    list?.flatMap((x) => {
      const s = items[`${kind}:${x.index ?? 0}`];
      const next = s ? fn(x, s) : x;
      return next ? [next] : [];
    });
  out.plots = (map(res.plots, 'plot', (p, s) => ({
    ...p,
    ...(s.visible === false ? { hidden: true, noScale: true, noStatus: true, noData: true } : {}),
    color: s.color ?? swap(p.color, s),
    colors: recolor(p.colors, s),
    width: s.width ?? p.width,
    style: (s.style as typeof p.style | undefined) ?? p.style,
    lineStyle: s.lineStyle ?? p.lineStyle,
    trackPrice: s.trackPrice ?? p.trackPrice,
  })) ?? []).map((p) => {
    const one = styles.precision === undefined ? p : { ...p, precision: styles.precision };
    return {
      ...one,
      ...(styles.scaleLabels === false ? { noScale: true } : {}),
      ...(styles.statusValues === false ? { noStatus: true } : {}),
    };
  });
  out.candles = map(res.candles, 'candle', (c, s) => ({
    ...c,
    ...(s.visible === false ? { hidden: true, noScale: true, noStatus: true, noData: true } : {}),
    color: s.color ?? swap(c.color, s),
    colors: recolor(c.colors, s),
  }))?.map((c) => ({
    ...c,
    ...(styles.scaleLabels === false ? { noScale: true } : {}),
    ...(styles.statusValues === false ? { noStatus: true } : {}),
  }));
  out.hlines = map(res.hlines, 'hline', (h, s) => ({
    ...h,
    color: s.visible === false ? undefined : (s.color ?? h.color),
    width: s.width ?? h.width,
    style: s.lineStyle ?? h.style,
    price: s.price ?? h.price,
  }));
  out.fills = map(res.fills, 'fill', (f, s) =>
    s.visible === false ? null : { ...f, color: s.color ?? swap(f.color, s), colors: recolor(f.colors, s), topColors: recolor(f.topColors, s), bottomColors: recolor(f.bottomColors, s) },
  );
  out.shapes = map(res.shapes, 'shape', (x, s) => {
    if (s.visible === false) return null;
    const points = s.color || s.colors ? x.points.map((p) => (p.c ? { ...p, c: swap(p.c, s) } : p)) : x.points;
    return { ...x, color: s.color ?? swap(x.color, s), points, style: s.style ?? x.style };
  });
  const runs = (kind: string, list: IndicatorRunResult['bgcolors']) =>
    map(list, kind, (b, s) => (s.visible === false ? null : s.colors ? { ...b, runs: b.runs.map((r) => ({ ...r, c: swap(r.c, s) })) } : b));
  out.bgcolors = runs('bg', res.bgcolors);
  out.barcolors = runs('barcolor', res.barcolors);
  for (const k of OBJECT_KINDS) if (items[k]?.visible === false) out[k] = undefined;
  return out;
}

/** The different colours a list has, in order of appearance; null when there are too many to choose from. */
export function distinctColors(lists: ReadonlyArray<ReadonlyArray<string | null | undefined> | undefined>, most = 8): string[] | null {
  const seen = new Set<string>();
  for (const l of lists) {
    for (const c of l ?? []) {
      if (c) seen.add(c);
      if (seen.size > most) return null;
    }
  }
  return Array.from(seen);
}
