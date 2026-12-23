import type { TableCell, TableObject } from '../../net/types';
import { fontOf, sizeToPx, textWidth, type Scope, type TipArea } from './place';

const PAD_X = 5;
const PAD_Y = 2.5;
const LINE = 1.3;
const MARGIN = 6;

export interface PlacedCell {
  cell: TableCell;
  left: number;
  top: number;
  width: number;
  height: number;
  lines: string[];
  px: number;
}

export interface TableLayout {
  left: number;
  top: number;
  width: number;
  height: number;
  cells: PlacedCell[];
  /** Edges of columns and rows, for the borders */
  xs: number[];
  ys: number[];
}

/**
 * Sizes and places of the cells in CSS pixels. Columns and rows are as large as
 * their largest cell asks for, by its text or in percent of the pane; merged
 * cells take the room of all of them and widen the last where that is too little.
 */
export function layoutTable(
  t: TableObject,
  pane: { width: number; height: number },
  measure: (text: string, px: number, cell: TableCell) => number,
): TableLayout {
  const frame = t.frame ? (t.frameWidth ?? 0) : 0;
  const line = t.border ? (t.borderWidth ?? 0) : 0;
  const cols = new Array<number>(t.cols).fill(0);
  const rows = new Array<number>(t.rows).fill(0);
  const merges = t.merges ?? [];
  const mergeOf = (c: TableCell) => merges.find(([c1, r1, c2, r2]) => c.col >= c1 && c.col <= c2 && c.row >= r1 && c.row <= r2);
  const sized = t.cells
    .filter((c) => c.col < t.cols && c.row < t.rows)
    .map((cell) => {
      const px = sizeToPx(cell.size, 11);
      const lines = cell.text ? cell.text.split('\n') : [];
      const w = cell.w ? (cell.w / 100) * pane.width : lines.reduce((m, l) => Math.max(m, measure(l, px, cell)), 0) + (lines.length ? 2 * PAD_X : 0);
      const h = cell.h ? (cell.h / 100) * pane.height : lines.length * px * LINE + (lines.length ? 2 * PAD_Y : 0);
      return { cell, px, lines, w, h, merge: mergeOf(cell) };
    });
  for (const s of sized) {
    if (s.merge) continue;
    cols[s.cell.col] = Math.max(cols[s.cell.col], s.w);
    rows[s.cell.row] = Math.max(rows[s.cell.row], s.h);
  }
  const sum = (a: number[], from: number, to: number): number => a.slice(from, to + 1).reduce((x, y) => x + y, 0) + (to - from) * line;
  for (const s of sized) {
    if (!s.merge || s.merge[0] !== s.cell.col || s.merge[1] !== s.cell.row) continue;
    const [c1, r1, c2, r2] = s.merge;
    cols[c2] += Math.max(0, s.w - sum(cols, c1, c2));
    rows[r2] += Math.max(0, s.h - sum(rows, r1, r2));
  }
  const edges = (sizes: number[]): number[] => {
    const out = [frame];
    for (const x of sizes) out.push(out[out.length - 1] + x + (x > 0 ? line : 0));
    return out;
  };
  const xs = edges(cols);
  const ys = edges(rows);
  const width = xs[t.cols] - (xs[t.cols] > frame ? line : 0) + frame;
  const height = ys[t.rows] - (ys[t.rows] > frame ? line : 0) + frame;
  const [v, h] = t.position.split('_');
  const left = h === 'left' ? MARGIN : h === 'right' ? pane.width - width - MARGIN : (pane.width - width) / 2;
  const top = v === 'top' ? MARGIN : v === 'bottom' ? pane.height - height - MARGIN : (pane.height - height) / 2;
  const cells: PlacedCell[] = [];
  for (const s of sized) {
    const [c1, r1, c2, r2] = s.merge ?? [s.cell.col, s.cell.row, s.cell.col, s.cell.row];
    if (s.cell.col !== c1 || s.cell.row !== r1) continue;
    cells.push({ cell: s.cell, px: s.px, lines: s.lines, left: xs[c1], top: ys[r1], width: sum(cols, c1, c2), height: sum(rows, r1, r2) });
  }
  return { left, top, width, height, cells, xs, ys };
}

export function drawTable(s: Scope, t: TableObject, tips: TipArea[]): void {
  const { ctx, hpr, vpr } = s;
  // Measured in canvas pixels, laid out in CSS pixels.
  const l = layoutTable(t, { width: s.width / hpr, height: s.height / vpr }, (text, px, cell) => textWidth(ctx, fontOf(px * vpr, cell), text) / hpr);
  if (l.width <= 0 || l.height <= 0) return;
  const rect = (x: number, y: number, w: number, h: number): [number, number, number, number] => {
    const x1 = Math.round((l.left + x) * hpr);
    const y1 = Math.round((l.top + y) * vpr);
    return [x1, y1, Math.round((l.left + x + w) * hpr) - x1, Math.round((l.top + y + h) * vpr) - y1];
  };
  const frame = t.frame ? (t.frameWidth ?? 0) : 0;
  const line = t.border ? (t.borderWidth ?? 0) : 0;
  const [x0, y0, w0, h0] = rect(0, 0, l.width, l.height);
  tips.push({ left: x0, top: y0, right: x0 + w0, bottom: y0 + h0, text: '' });
  if (t.bg) {
    ctx.fillStyle = t.bg;
    ctx.fillRect(...rect(0, 0, l.width, l.height));
  }
  for (const c of l.cells) {
    if (c.cell.bg) {
      ctx.fillStyle = c.cell.bg;
      ctx.fillRect(...rect(c.left, c.top, c.width, c.height));
    }
    if (line && t.border) {
      // Between cells only: the outer edge is the frame's.
      ctx.fillStyle = t.border;
      if (c.left + c.width + line < l.width - frame) ctx.fillRect(...rect(c.left + c.width, c.top, line, c.height + line));
      if (c.top + c.height + line < l.height - frame) ctx.fillRect(...rect(c.left, c.top + c.height, c.width, line));
    }
    drawCellText(s, l, c);
    if (c.cell.tooltip) {
      const [x, y, w, h] = rect(c.left, c.top, c.width, c.height);
      tips.push({ left: x, top: y, right: x + w, bottom: y + h, text: c.cell.tooltip });
    }
  }
  if (frame && t.frame) {
    ctx.fillStyle = t.frame;
    ctx.fillRect(...rect(0, 0, l.width, frame));
    ctx.fillRect(...rect(0, l.height - frame, l.width, frame));
    ctx.fillRect(...rect(0, 0, frame, l.height));
    ctx.fillRect(...rect(l.width - frame, 0, frame, l.height));
  }
}

function drawCellText(s: Scope, l: TableLayout, c: PlacedCell): void {
  if (!c.cell.tc || c.lines.length === 0) return;
  const { ctx, hpr, vpr } = s;
  const { hAlign, vAlign } = c.cell;
  ctx.font = fontOf(c.px * vpr, c.cell);
  ctx.fillStyle = c.cell.tc;
  ctx.textBaseline = 'middle';
  ctx.textAlign = hAlign === 'left' ? 'left' : hAlign === 'right' ? 'right' : 'center';
  const x = l.left + c.left + (hAlign === 'left' ? PAD_X : hAlign === 'right' ? c.width - PAD_X : c.width / 2);
  const lh = c.px * LINE;
  const total = c.lines.length * lh;
  const y = l.top + c.top + (vAlign === 'top' ? PAD_Y : vAlign === 'bottom' ? c.height - PAD_Y - total : (c.height - total) / 2);
  c.lines.forEach((t, i) => ctx.fillText(t, x * hpr, (y + lh * (i + 0.5)) * vpr));
}
