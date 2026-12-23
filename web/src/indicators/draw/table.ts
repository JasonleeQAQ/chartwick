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
  /** All places of the grid that have a size, merged ones as one: also those without a cell have lines around them */
  places: Array<Pick<PlacedCell, 'left' | 'top' | 'width' | 'height'>>;
  /** Edges of columns and rows, for the borders */
  xs: number[];
  ys: number[];
}

/** Where a table stands, which is also what tells it from the others of its script. */
export const tableKey = (t: Pick<TableObject, 'position' | 'overlay'>): string => `${t.overlay ? 'bars' : 'pane'}.${t.position}`;

/** Of several tables at one place only the newest is seen. One that has got no cells yet hides none. */
export function seenTables(list: readonly TableObject[] | undefined): TableObject[] {
  const by = new Map<string, TableObject>();
  for (const t of list ?? []) if (t.cells.length > 0) by.set(tableKey(t), t);
  return Array.from(by.values());
}

/** One as large as the pane leaves no margin. */
const marginOf = (pane: number, size: number): number => Math.max(0, Math.min(MARGIN, (pane - size) / 2));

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
  const owner = new Map<number, NonNullable<TableObject['merges']>[number]>();
  for (const m of merges) for (let r = m[1]; r <= m[3]; r++) for (let c = m[0]; c <= m[2]; c++) owner.set(r * t.cols + c, m);
  const sized = t.cells
    .filter((c) => c.col < t.cols && c.row < t.rows)
    .map((cell) => {
      const px = sizeToPx(cell.size, 11);
      const lines = cell.text ? cell.text.split('\n') : [];
      const w = cell.w ? (cell.w / 100) * pane.width : lines.reduce((m, l) => Math.max(m, measure(l, px, cell)), 0) + (lines.length ? 2 * PAD_X : 0);
      const h = cell.h ? (cell.h / 100) * pane.height : lines.length * px * LINE + (lines.length ? 2 * PAD_Y : 0);
      return { cell, px, lines, w, h, merge: owner.get(cell.row * t.cols + cell.col) };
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
  const [mx, my] = [marginOf(pane.width, width), marginOf(pane.height, height)];
  const left = h === 'left' ? mx : h === 'right' ? pane.width - width - mx : (pane.width - width) / 2;
  const top = v === 'top' ? my : v === 'bottom' ? pane.height - height - my : (pane.height - height) / 2;
  const cells: PlacedCell[] = [];
  for (const s of sized) {
    const [c1, r1, c2, r2] = s.merge ?? [s.cell.col, s.cell.row, s.cell.col, s.cell.row];
    if (s.cell.col !== c1 || s.cell.row !== r1) continue;
    cells.push({ cell: s.cell, px: s.px, lines: s.lines, left: xs[c1], top: ys[r1], width: sum(cols, c1, c2), height: sum(rows, r1, r2) });
  }
  const area = (c1: number, r1: number, c2: number, r2: number): TableLayout['places'][number] => ({ left: xs[c1], top: ys[r1], width: sum(cols, c1, c2), height: sum(rows, r1, r2) });
  const places = merges.map((m) => area(...m));
  if (line) for (let r = 0; r < t.rows; r++) for (let c = 0; c < t.cols; c++) if (!owner.has(r * t.cols + c)) places.push(area(c, r, c, r));
  return { left, top, width, height, cells, xs, ys, places: places.filter((x) => x.width > 0 && x.height > 0) };
}

/** How a table was last drawn. It is drawn again with every move of the pointer, but changes only with new values. */
interface Drawn {
  size: string;
  /** With those cells and places only that are in the pane: a script may have 10,000 columns */
  l: TableLayout;
  tips: TipArea[];
  /** What is in the pane as a picture, from the second time on when it has many cells */
  picture?: HTMLCanvasElement;
}
const drawn = new WeakMap<TableObject, Drawn>();
const MANY = 40;

export function drawTable(s: Scope, t: TableObject, tips: TipArea[]): void {
  const { ctx, hpr, vpr } = s;
  const size = [s.width, s.height, hpr, vpr].join();
  const was = drawn.get(t);
  const again = was?.size === size;
  const d: Drawn = was && again ? was : { size, ...inSight(s, t) };
  if (!again) drawn.set(t, d);
  tips.push(...d.tips);
  if (d.tips.length === 0) return;
  const { l } = d;
  const rect = onCanvas(s, l);
  const [x, y, w, h] = rect(0, 0, l.width, l.height);
  const [x0, y0] = [Math.max(0, x), Math.max(0, y)];
  const [w0, h0] = [Math.min(s.width, x + w) - x0, Math.min(s.height, y + h) - y0];
  if (w0 <= 0 || h0 <= 0) return;
  if (again && !d.picture && l.cells.length > MANY) {
    const picture = document.createElement('canvas');
    picture.width = Math.ceil(w0);
    picture.height = Math.ceil(h0);
    const to = picture.getContext('2d');
    if (to) {
      to.translate(-x0, -y0);
      paintTable({ ...s, ctx: to }, t, l, rect);
      d.picture = picture;
    }
  }
  if (d.picture) ctx.drawImage(d.picture, x0, y0);
  else paintTable(s, t, l, rect);
}

type ToRect = (x: number, y: number, w: number, h: number) => Rect;
/** From the table's CSS pixels to those of the canvas */
const onCanvas = ({ hpr, vpr }: Scope, l: TableLayout): ToRect => (x, y, w, h) => {
  const x1 = Math.round((l.left + x) * hpr);
  const y1 = Math.round((l.top + y) * vpr);
  return [x1, y1, Math.round((l.left + x + w) * hpr) - x1, Math.round((l.top + y + h) * vpr) - y1];
};

function inSight(s: Scope, t: TableObject): Pick<Drawn, 'l' | 'tips'> {
  const { ctx, hpr, vpr } = s;
  const pane = { width: s.width / hpr, height: s.height / vpr };
  // Measured in canvas pixels, laid out in CSS pixels.
  const all = layoutTable(t, pane, (text, px, cell) => textWidth(ctx, fontOf(px * vpr, cell), text) / hpr);
  if (all.width <= 0 || all.height <= 0) return { l: all, tips: [] };
  const seen = (c: TableLayout['places'][number]): boolean =>
    all.left + c.left < pane.width && all.left + c.left + c.width > 0 && all.top + c.top < pane.height && all.top + c.top + c.height > 0;
  const l = { ...all, cells: all.cells.filter(seen), places: all.places.filter(seen) };
  const rect = onCanvas(s, l);
  const table = tableKey(t);
  const area = (r: Rect, more: Partial<TipArea>): TipArea => ({ left: r[0], top: r[1], right: r[0] + r[2], bottom: r[1] + r[3], text: '', table, ...more });
  return {
    l,
    tips: [
      area(rect(0, 0, l.width, l.height), {}),
      ...l.cells.map((c) => area(rect(c.left, c.top, c.width, c.height), { text: c.cell.tooltip ?? '', cell: { col: c.cell.col, row: c.cell.row } })),
    ],
  };
}

type Rect = [number, number, number, number];

function paintTable(s: Scope, t: TableObject, l: TableLayout, rect: ToRect): void {
  const { ctx } = s;
  const frame = t.frame ? (t.frameWidth ?? 0) : 0;
  const line = t.border ? (t.borderWidth ?? 0) : 0;
  if (t.bg) {
    ctx.fillStyle = t.bg;
    ctx.fillRect(...rect(0, 0, l.width, l.height));
  }
  for (const c of l.cells) {
    if (c.cell.bg) {
      ctx.fillStyle = c.cell.bg;
      ctx.fillRect(...rect(c.left, c.top, c.width, c.height));
    }
    drawCellText(s, l, c, rect);
  }
  if (line && t.border) {
    // Between cells only: the outer edge is the frame's.
    ctx.fillStyle = t.border;
    for (const c of l.places) {
      if (c.left + c.width + line < l.width - frame) ctx.fillRect(...rect(c.left + c.width, c.top, line, c.height + (c.top + c.height + line < l.height - frame ? line : 0)));
      if (c.top + c.height + line < l.height - frame) ctx.fillRect(...rect(c.left, c.top + c.height, c.width, line));
    }
  }
  if (frame && t.frame) {
    ctx.fillStyle = t.frame;
    ctx.fillRect(...rect(0, 0, l.width, frame));
    ctx.fillRect(...rect(0, l.height - frame, l.width, frame));
    ctx.fillRect(...rect(0, frame, frame, l.height - 2 * frame));
    ctx.fillRect(...rect(l.width - frame, frame, frame, l.height - 2 * frame));
  }
}

function drawCellText(s: Scope, l: TableLayout, c: PlacedCell, rect: ToRect): void {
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
  // Only a size in percent can be too small for the text: it ends at the cell, as the next one has its own.
  const cut = Boolean(c.cell.w || c.cell.h);
  if (cut) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(...rect(c.left, c.top, c.width, c.height));
    ctx.clip();
  }
  c.lines.forEach((t, i) => ctx.fillText(t, x * hpr, (y + lh * (i + 0.5)) * vpr));
  if (cut) ctx.restore();
}
