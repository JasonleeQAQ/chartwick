import type { OptionSpec } from '../../ui/options';
import { toPt, type GeoCtx } from '../context';
import type { Pt } from '../geometry';
import type { Drawing } from '../model';
import { defineTools, styleOf, type Handle, type Style, type ToolAction, type ToolDef } from '../registry';
import { layoutText, line, rect, text, type Shape } from '../shapes';

interface TableStyle extends Style {
  bgColor: string;
  borderColor: string;
  header: boolean;
}
interface Grid {
  cells: string[][];
  widths: number[];
}

const WIDTH = 90;
const MIN_WIDTH = 24;
const MAX_SIDE = 30;
const PAD = 5;

const pinned = (d: Drawing): boolean => d.tool === 'anchoredtable';
const placeOf = (d: Drawing, ctx: GeoCtx): Pt => (pinned(d) ? { x: d.points[0].t * ctx.w, y: d.points[0].p * ctx.h } : toPt(ctx, d.points[0]));

const blank = (rows: number, cols: number): Grid => ({ cells: Array.from({ length: rows }, () => Array<string>(cols).fill('')), widths: Array<number>(cols).fill(WIDTH) });

/** The cells as stored, made rectangular. */
export function gridOf(d: Drawing): Grid {
  const raw = d.data as Partial<Grid> | undefined;
  if (!Array.isArray(raw?.cells) || !Array.isArray(raw.widths) || raw.cells.length === 0 || raw.widths.length === 0) return blank(3, 3);
  const widths = raw.widths.slice(0, MAX_SIDE).map((w) => (Number.isFinite(w) ? Math.max(MIN_WIDTH, w) : WIDTH));
  return { widths, cells: raw.cells.slice(0, MAX_SIDE).map((r) => widths.map((_, c) => String((Array.isArray(r) ? r[c] : '') ?? ''))) };
}

const cellAt = (part: string | undefined): [number, number] | null => {
  const m = /^cell:(\d+):(\d+)$/.exec(part ?? '');
  return m ? [Number(m[1]), Number(m[2])] : null;
};
const put = (d: Drawing, g: Grid): Partial<Drawing> => ({ data: { ...d.data, ...g } });

function layout(d: Drawing, ctx: GeoCtx): { g: Grid; s: TableStyle; at: Pt; xs: number[]; ys: number[]; cells: Shape[] } {
  const s = styleOf<TableStyle>(d);
  const g = gridOf(d);
  const at = placeOf(d, ctx);
  const xs = [at.x];
  for (const w of g.widths) xs.push(xs[xs.length - 1] + w);
  const ys = [at.y];
  const cells: Shape[] = [];
  g.cells.forEach((row, r) => {
    const y = ys[r];
    const shapes = row.map((v, c) => text(xs[c] + PAD, y + PAD, v, s.fontSize, s.textColor || ctx.textColor, { h: 'left', v: 'top', bold: s.bold || (s.header && r === 0), italic: s.italic, wrap: g.widths[c] - 2 * PAD, part: `cell:${r}:${c}` }));
    ys.push(y + Math.max(...shapes.map((t) => layoutText(t, ctx.measure).h)) + 2 * PAD);
    cells.push(...shapes);
  });
  return { g, s, at, xs, ys, cells };
}

function geometry(d: Drawing, ctx: GeoCtx): Shape[] {
  const { g, s, xs, ys, cells } = layout(d, ctx);
  const [right, bottom] = [xs[xs.length - 1], ys[ys.length - 1]];
  const stroke = { color: s.borderColor, width: 1 };
  // One area per cell, so that a click tells which one it meant.
  const areas = g.cells.flatMap((row, r) => row.map((_, c) => rect({ x: xs[c], y: ys[r] }, { x: xs[c + 1], y: ys[r + 1] }, { fill: s.bgColor || ctx.bgColor, part: `cell:${r}:${c}` })));
  return [
    ...areas,
    ...ys.map((y) => line({ x: xs[0], y }, { x: right, y }, stroke, { part: 'border' })),
    ...xs.map((x) => line({ x, y: ys[0] }, { x, y: bottom }, stroke, { part: 'border' })),
    ...cells,
  ];
}

const handles = (d: Drawing, ctx: GeoCtx): Handle[] => {
  const { at, xs } = layout(d, ctx);
  return [{ id: 'p0', ...at }, ...xs.slice(1).map((x, c): Handle => ({ id: `col:${c}`, x, y: at.y, square: true, cursor: 'ew-resize' }))];
};

const moveHandle: NonNullable<ToolDef['moveHandle']> = (d, handle, to, ctx) => {
  if (handle === 'p0') return { points: [pinned(d) ? { t: to.x / ctx.w, p: to.y / ctx.h } : { t: ctx.t(to.x), p: ctx.p(to.y) }] };
  const { g, xs } = layout(d, ctx);
  const c = Number(handle.slice(4));
  return put(d, { ...g, widths: g.widths.map((w, i) => (i === c ? Math.max(MIN_WIDTH, Math.round(to.x - xs[c])) : w)) });
};

const insert = <T>(list: readonly T[], at: number, v: T): T[] => [...list.slice(0, at), v, ...list.slice(at)];
const without = <T>(list: readonly T[], at: number): T[] => list.filter((_, i) => i !== at);

function menu(d: Drawing, part?: string): ToolAction[] {
  const g = gridOf(d);
  const [r, c] = cellAt(part) ?? [g.cells.length - 1, g.widths.length - 1];
  const row = (at: number) => (x: Drawing): Partial<Drawing> => {
    const now = gridOf(x);
    return put(x, { ...now, cells: insert(now.cells, at, now.widths.map(() => '')) });
  };
  const col = (at: number) => (x: Drawing): Partial<Drawing> => {
    const now = gridOf(x);
    return put(x, { widths: insert(now.widths, at, WIDTH), cells: now.cells.map((q) => insert(q, at, '')) });
  };
  const more = g.cells.length < MAX_SIDE;
  const wider = g.widths.length < MAX_SIDE;
  return [
    ...(more ? [{ id: 'rowAbove', label: 'dr.table.rowAbove', apply: row(r) }, { id: 'rowBelow', label: 'dr.table.rowBelow', apply: row(r + 1) }] : []),
    ...(wider ? [{ id: 'colLeft', label: 'dr.table.colLeft', apply: col(c) }, { id: 'colRight', label: 'dr.table.colRight', apply: col(c + 1) }] : []),
    ...(g.cells.length > 1 ? [{ id: 'rowRemove', label: 'dr.table.rowRemove', apply: (x: Drawing) => put(x, { ...gridOf(x), cells: without(gridOf(x).cells, r) }) }] : []),
    ...(g.widths.length > 1 ? [{ id: 'colRemove', label: 'dr.table.colRemove', apply: (x: Drawing) => put(x, { widths: without(gridOf(x).widths, c), cells: gridOf(x).cells.map((q) => without(q, c)) }) }] : []),
  ];
}

const props: OptionSpec[] = [
  { key: 'bgColor', label: 'dr.background', kind: 'color', opacity: true, allowEmpty: true },
  { key: 'borderColor', label: 'dr.border', kind: 'color', opacity: true },
  { key: 'header', label: 'dr.table.header', kind: 'bool' },
  { key: 'textColor', label: 'dr.text', kind: 'color', opacity: true, allowEmpty: true },
  { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize', inline: true },
  { key: 'bold', label: 'dr.bold', kind: 'bool' },
  { key: 'italic', label: 'dr.italic', kind: 'bool' },
];

const table: ToolDef = {
  id: 'table',
  title: 'tool.table',
  icon: 'draw-table',
  group: 'text',
  section: 'dr.section.content',
  points: 1,
  defaults: { bgColor: '', borderColor: '#787b86', header: true, textColor: '', fontSize: 12, bold: false, italic: false },
  props,
  capture: (d) => ({ ...gridOf(d) }),
  geometry,
  handles,
  moveHandle,
  menu,
  editPart: (d, part) => {
    const at = cellAt(part) ?? [0, 0];
    const value = gridOf(d).cells[at[0]]?.[at[1]];
    if (value === undefined) return null;
    const apply = (x: Drawing, v: string): Partial<Drawing> => {
      const g = gridOf(x);
      return put(x, { ...g, cells: g.cells.map((row, r) => (r === at[0] ? row.map((old, c) => (c === at[1] ? v : old)) : row)) });
    };
    // Tab goes through the cells row by row.
    const go = (step: number): string | null => {
      const { cells, widths } = gridOf(d);
      const i = at[0] * widths.length + at[1] + step;
      return i >= 0 && i < cells.length * widths.length ? `cell:${Math.floor(i / widths.length)}:${i % widths.length}` : null;
    };
    return { part: `cell:${at[0]}:${at[1]}`, value, apply, next: go(1), previous: go(-1) };
  },
};

defineTools(table, { ...table, id: 'anchoredtable', hidden: true, screen: true });
