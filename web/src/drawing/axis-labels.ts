import type { ISeriesPrimitiveAxisView } from 'lightweight-charts';
import { withAlpha } from '../ui/color';
import { contrastText } from '../ui/contrast';

/** Colours of axis labels, by the colour of the drawing; asked for with every frame */
const looks = new Map<string, { text: string; back: string }>();

export function axisLabel(coordinate: () => number, value: () => string, color: string): ISeriesPrimitiveAxisView {
  let look = looks.get(color);
  if (!look) looks.set(color, (look = { text: contrastText(color), back: withAlpha(color, 1) }));
  const { text, back } = look;
  return {
    coordinate,
    text: value,
    textColor: () => text,
    backColor: () => back,
    visible: () => Number.isFinite(coordinate()),
    tickVisible: () => false,
  };
}

/** As wide as the chart library draws a label of the time axis. */
export const labelWidth = (text: number, fontSize: number): number => Math.round(text) + (2 * 9 * fontSize) / 12;

/**
 * Middles of labels on a line of `total` pixels, moved apart as little as possible so that none covers another.
 * `xs` is where they want to be, in any order.
 */
export function spread(xs: readonly number[], widths: readonly number[], total: number, gap = 1): number[] {
  const order = xs.map((_, i) => i).sort((a, b) => xs[a] - xs[b]);
  /** Labels that touch: the middle of the first, their number, and how much room they take from first to last middle */
  const groups: Array<{ first: number; n: number; ids: number[]; offs: number[] }> = [];
  for (const i of order) {
    let g = { first: xs[i], n: 1, ids: [i], offs: [0] };
    for (let before = groups.at(-1); before; before = groups.at(-1)) {
      const step = (before.offs.at(-1) ?? 0) + (widths[before.ids.at(-1) ?? i] + widths[g.ids[0]]) / 2 + gap;
      if (before.first + step <= g.first) break;
      groups.pop();
      // Where all of them are nearest to where they want to be
      const first = (before.first * before.n + (g.first - step) * g.n) / (before.n + g.n);
      g = { first, n: before.n + g.n, ids: [...before.ids, ...g.ids], offs: [...before.offs, ...g.offs.map((o) => o + step)] };
    }
    groups.push(g);
  }
  const out = xs.slice();
  for (const g of groups) g.ids.forEach((id, k) => (out[id] = g.first + g.offs[k]));
  // In from the right end, then from the left one, which wins where there is no room for all.
  let edge = total;
  for (const i of order.slice().reverse()) edge = (out[i] = Math.min(out[i], edge - widths[i] / 2)) - widths[i] / 2 - gap;
  edge = 0;
  for (const i of order) edge = (out[i] = Math.max(out[i], edge + widths[i] / 2)) + widths[i] / 2 + gap;
  return out;
}

/** Lets what stands beside labels of the time axis fade out instead of being cut by them. */
export function fadeBeside(ctx: CanvasRenderingContext2D, labels: ReadonlyArray<{ x: number; w: number }>, fontSize: number, ground: string): void {
  const far = 22;
  // From below the border of the axis to where the chart library ends a label
  const [top, height] = [1, 5 + 1.5 * fontSize];
  for (const { x, w } of labels) {
    // Its width is rounded otherwise there: nothing may look out between label and fade.
    ctx.fillStyle = withAlpha(ground, 1);
    ctx.fillRect(x - w / 2, top, w, height);
    for (const side of [-1, 1]) {
      const from = x + (side * w) / 2;
      const g = ctx.createLinearGradient(from, 0, from + side * far, 0);
      g.addColorStop(0, withAlpha(ground, 1));
      g.addColorStop(0.4, withAlpha(ground, 0.85));
      g.addColorStop(1, withAlpha(ground, 0));
      ctx.fillStyle = g;
      ctx.fillRect(Math.min(from, from + side * far), top, far, height);
    }
  }
}
