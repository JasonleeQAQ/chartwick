import type { IndicatorRunResult, PlotResult } from '../net/types';
import { parseColor, toHex, withAlpha } from '../ui/color';
import { styled, type IndicatorStyles, type ItemStyle } from './styles';

/** Told apart from each other and from the bars, on dark and on light */
const COLORS = ['#ff9800', '#e91e63', '#00bcd4', '#9c27b0', '#8bc34a', '#f0b90b', '#3f51b5', '#009688', '#ff7043', '#ab47bc'];

const hue = (c: string | null | undefined): string => {
  const x = c ? parseColor(c) : null;
  return x ? toHex(x) : '';
};
/** Plots of one colour; those that change it by the bar say something with it. */
const plain = (r: IndicatorRunResult): PlotResult[] => r.plots.filter((p) => !p.hidden && !p.colors && hue(p.color));

/** The colour most plots have, the first of them where several do. */
function mainOf(r: IndicatorRunResult): string {
  const n = new Map<string, number>();
  for (const p of plain(r)) n.set(hue(p.color), (n.get(hue(p.color)) ?? 0) + 1);
  return Array.from(n).reduce((a, b) => (b[1] > a[1] ? b : a), ['', 0])[0];
}

/**
 * The look of an indicator that was just added, in another main colour if `same`, those of its kind on the chart,
 * have the one it would get. `beside`: whatever else is drawn there, whose colours are left out as long as there are others.
 */
export function apart(raw: IndicatorRunResult, styles: IndicatorStyles | undefined, same: readonly IndicatorRunResult[], beside: readonly IndicatorRunResult[]): IndicatorStyles | undefined {
  const now = styled(raw, styles);
  const main = mainOf(now);
  if (!main || !same.some((r) => mainOf(r) === main)) return styles;
  const taken = new Set([...same, ...beside, now].flatMap((r) => plain(r).map((p) => hue(p.color))));
  const kind = new Set(same.map(mainOf));
  const next = COLORS.find((c) => !taken.has(c)) ?? COLORS.find((c) => !kind.has(c) && c !== main);
  if (!next) return styles;
  const items: Record<string, ItemStyle> = { ...styles?.items };
  const paint = (key: string, own: string | null | undefined, shown: string | null | undefined): void => {
    if (!own || !shown || hue(shown) !== main) return;
    const { color: _, ...rest } = items[key] ?? {};
    const alpha = parseColor(shown)?.a ?? 1;
    items[key] = { ...rest, colors: { ...rest.colors, [own]: alpha < 1 ? withAlpha(next, alpha) : next } };
  };
  const shown = new Map(now.plots.map((p) => [p.index, p]));
  for (const p of plain(raw)) paint(`plot:${p.index}`, p.color, shown.get(p.index)?.color);
  const areas = new Map(now.fills?.map((f) => [f.index, f]));
  for (const f of raw.fills ?? []) if (!f.colors && !f.gradient) paint(`fill:${f.index ?? 0}`, f.color, areas.get(f.index)?.color);
  return { ...styles, items };
}
