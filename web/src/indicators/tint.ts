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
/** Those with a value somewhere: bands that are switched off have none. */
const lines = (r: IndicatorRunResult): PlotResult[] => plain(r).filter((p) => p.values.some((v) => v !== null && v !== undefined));

/** The colour most plots have, the first of them where several do. */
function mainOf(r: IndicatorRunResult): string {
  const n = new Map<string, number>();
  for (const p of plain(r)) n.set(hue(p.color), (n.get(hue(p.color)) ?? 0) + 1);
  return Array.from(n).reduce((a, b) => (b[1] > a[1] ? b : a), ['', 0])[0];
}

/**
 * The colour of its one line, or of the one in the middle of pairs of bands, if the script chose it and something
 * beside it has that colour too. Others are known by their shape, or by colours that belong together.
 */
function lost(now: IndicatorRunResult, styles: IndicatorStyles | undefined, beside: readonly IndicatorRunResult[]): string {
  const n = new Map<string, PlotResult[]>();
  for (const p of lines(now)) n.set(hue(p.color), [...(n.get(hue(p.color)) ?? []), p]);
  const single = [...n.values()].filter((l) => l.length === 1);
  if (single.length !== 1 || [...n.values()].some((l) => l.length > 2)) return '';
  const [line] = single[0];
  const main = hue(line.color);
  if (Object.keys(styles?.items?.[`plot:${line.index}`]?.colors ?? {}).length > 0) return '';
  return beside.some((r) => lines(r).some((p) => hue(p.color) === main)) ? main : '';
}

/**
 * The look of an indicator that was just added, in another main colour if `same`, those of its kind on the chart,
 * have the one it would get; its single line gets another one too if one `beside` it has that colour.
 * `beside`: whatever else is drawn there, whose colours are left out as long as there are others.
 * `keep`: a script somebody has coloured himself is only told apart from its kind.
 */
export function apart(raw: IndicatorRunResult, styles: IndicatorStyles | undefined, same: readonly IndicatorRunResult[], beside: readonly IndicatorRunResult[], keep = false): IndicatorStyles | undefined {
  const now = styled(raw, styles);
  const main = mainOf(now);
  const change = new Set([main && same.some((r) => mainOf(r) === main) ? main : '', keep ? '' : lost(now, styles, beside)].filter(Boolean));
  const taken = new Set([...same, ...beside, now].flatMap((r) => plain(r).map((p) => hue(p.color))));
  const kind = new Set(same.map(mainOf));
  let out = styles;
  for (const from of change) {
    const next = COLORS.find((c) => !taken.has(c)) ?? COLORS.find((c) => !kind.has(c) && c !== from);
    if (!next) continue;
    taken.add(next);
    out = painted(raw, out, from, next);
  }
  return out;
}

/** Whatever is shown in the colour `from`, in `next` */
function painted(raw: IndicatorRunResult, styles: IndicatorStyles | undefined, from: string, next: string): IndicatorStyles {
  const now = styled(raw, styles);
  const items: Record<string, ItemStyle> = { ...styles?.items };
  const paint = (key: string, own: string | null | undefined, shown: string | null | undefined): void => {
    if (!own || !shown || hue(shown) !== from) return;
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
