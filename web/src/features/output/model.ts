import type { TableCell, TableObject } from '../../net/types';

/** A table of a script as rows of text: what the panel shows, the clipboard gets and a file has. */
export interface Grid {
  /** Rows above the heads: a title over the whole width */
  titles: GridCell[][];
  /** The names of the columns, where the script has a row of them */
  heads: GridCell[] | null;
  body: GridCell[][];
  cols: number;
  /** By column: whether what stands below the heads are numbers */
  numeric: boolean[];
  /** Rows can change places: none reaches over another one */
  sortable: boolean;
}

export interface GridCell {
  /** Place in the grid, without the columns that have no text */
  col: number;
  colSpan: number;
  rowSpan: number;
  text: string;
  /** As the script gave it; missing for a place without a cell */
  cell?: TableCell;
}

export interface Sort {
  col: number;
  dir: 'asc' | 'desc';
}

const BLANK = /^(|[-–—]+|n\/?a|nan|null|∅)$/i;
export const isBlank = (text: string): boolean => BLANK.test(text.trim());

/** As the engine writes numbers, and people around them: +1,234.5 %, $3.2B, (4.1), ▲ 2 */
const NUMBER = /^[▲▼△▽⬆⬇↑↓]?\s*(\()?\s*([+\-−–])?\s*(?:[A-Z]{0,3}[$€£¥₿])?\s*([+\-−–])?(\d{1,3}(?:,\d{3})+(?:\.\d*)?|\d*\.?\d+(?:e[+-]?\d+)?|\d+\.)\s*([KkMBT]|bps|[x×%‰])?(?:\s?[A-Z]{3,4})?\s*(\))?\s*[▲▼△▽⬆⬇↑↓]?$/;
const DATE = /^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const TIMES: Record<string, number> = { K: 1e3, k: 1e3, M: 1e6, B: 1e9, T: 1e12 };

/** The number a cell says, for the order of rows; a date counts as one. Null for anything else. */
export function numberOf(text: string): number | null {
  const s = text.trim();
  if (s === '' || s.length > 60) return null;
  const d = DATE.exec(s);
  if (d && Number(d[2]) >= 1 && Number(d[2]) <= 12) return Date.UTC(+d[1], +d[2] - 1, +(d[3] ?? 1), +(d[4] ?? 0), +(d[5] ?? 0), +(d[6] ?? 0));
  const m = NUMBER.exec(s);
  if (!m) return null;
  const v = Number(m[4].replaceAll(',', '')) * (TIMES[m[5] ?? ''] ?? 1);
  if (!Number.isFinite(v)) return null;
  const minus = Boolean(m[1] && m[6]) || /[-−–]/.test(`${m[2] ?? ''}${m[3] ?? ''}`);
  return minus ? -v : v;
}

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** Rows and columns without any text are room on the chart, and nothing to read. */
function used(t: TableObject, cells: ReadonlyArray<{ c: TableCell; to: [number, number] }>): { cols: number[]; rows: number[] } {
  const [cols, rows] = [new Set<number>(), new Set<number>()];
  // First those that need the place for themselves, then merged ones, which may have it already.
  const size = (x: (typeof cells)[number]): number => (x.to[0] - x.c.col + 1) * (x.to[1] - x.c.row + 1);
  for (const x of cells.slice().sort((a, b) => size(a) - size(b))) {
    if (!x.c.text?.trim()) continue;
    if (!range(x.c.col, x.to[0]).some((c) => cols.has(c))) cols.add(x.c.col);
    if (!range(x.c.row, x.to[1]).some((r) => rows.has(r))) rows.add(x.c.row);
  }
  const all = (n: number, of: Set<number>): number[] => range(0, n - 1).filter((i) => of.has(i));
  return { cols: all(t.cols, cols), rows: all(t.rows, rows) };
}

export function gridOf(t: TableObject): Grid {
  const owner = new Map<number, NonNullable<TableObject['merges']>[number]>();
  for (const m of t.merges ?? []) for (let r = m[1]; r <= m[3]; r++) for (let c = m[0]; c <= m[2]; c++) owner.set(r * t.cols + c, m);
  const cells = t.cells.flatMap((c) => {
    if (c.col >= t.cols || c.row >= t.rows) return [];
    const m = owner.get(c.row * t.cols + c.col);
    if (!m) return [{ c, to: [c.col, c.row] as [number, number] }];
    return m[0] === c.col && m[1] === c.row ? [{ c, to: [m[2], m[3]] as [number, number] }] : [];
  });
  const { cols, rows } = used(t, cells);
  const colAt = new Map(cols.map((c, i) => [c, i]));
  const rowAt = new Map(rows.map((r, i) => [r, i]));
  const places: Array<Array<GridCell | 'covered' | undefined>> = rows.map(() => new Array(cols.length).fill(undefined));
  for (const { c, to } of cells) {
    const across = range(c.col, to[0]).flatMap((x) => colAt.get(x) ?? []);
    const down = range(c.row, to[1]).flatMap((r) => rowAt.get(r) ?? []);
    if (across.length === 0 || down.length === 0) continue;
    for (const r of down) for (const x of across) places[r][x] = 'covered';
    places[down[0]][across[0]] = { col: across[0], colSpan: across.length, rowSpan: down.length, text: c.text ?? '', cell: c };
  }
  const all = places.map((row) => row.flatMap((x, col): GridCell[] => (x === 'covered' ? [] : [x ?? { col, colSpan: 1, rowSpan: 1, text: '' }])));
  return split(all, cols.length);
}

/** More rows than these above the heads are no titles. */
const TITLES = 3;

function split(all: GridCell[][], cols: number): Grid {
  const numericFrom = (from: number): boolean[] => {
    const [texts, numbers] = [new Array<number>(cols).fill(0), new Array<number>(cols).fill(0)];
    for (const c of all.slice(from).flat()) {
      if (c.colSpan > 1 || isBlank(c.text)) continue;
      texts[c.col]++;
      if (numberOf(c.text) !== null) numbers[c.col]++;
    }
    // One word among many numbers, as of a total, does not make them words.
    return numbers.map((n, i) => n >= 2 && n >= texts[i] * 0.8);
  };
  const alone = (r: GridCell[]): boolean => cols > 1 && r.filter((c) => !isBlank(c.text)).length <= 1 && r.every((c) => c.rowSpan === 1);
  let from = 0;
  while (from <= TITLES && from < all.length - 1 && alone(all[from])) from++;
  if (from > TITLES) from = 0;
  const names = all[from] ?? [];
  const below = numericFrom(from + 1);
  const heads = names.every((c) => c.rowSpan === 1 && c.colSpan === 1) && names.some((c) => below[c.col] && !isBlank(c.text) && numberOf(c.text) === null);
  const body = all.slice(heads ? from + 1 : from);
  return {
    titles: all.slice(0, from),
    heads: heads ? names : null,
    body,
    cols,
    numeric: heads ? below : numericFrom(from),
    sortable: body.length > 1 && body.every((r) => r.every((c) => c.rowSpan === 1)),
  };
}

/** What the panel puts on the screen. A script may have 10,000 columns or rows, which nobody reads there; copies and files have all. */
export const MOST = { cols: 100, rows: 500, cells: 4000 };

/** The rows in their order, and of a very large table its beginning */
export function shownOf(g: Grid, order: readonly number[]): Grid {
  const cols = Math.min(g.cols, MOST.cols);
  const rows = Math.min(order.length, MOST.rows, Math.floor(MOST.cells / Math.max(1, cols)));
  const cut = (r: GridCell[], left: number): GridCell[] =>
    r.flatMap((c) => {
      if (c.col >= cols) return [];
      const [colSpan, rowSpan] = [Math.min(c.colSpan, cols - c.col), Math.min(c.rowSpan, left)];
      return [colSpan === c.colSpan && rowSpan === c.rowSpan ? c : { ...c, colSpan, rowSpan }];
    });
  return {
    ...g,
    titles: g.titles.map((r) => cut(r, 1)),
    heads: g.heads && cut(g.heads, 1),
    body: order.slice(0, rows).map((i, at) => cut(g.body[i], rows - at)),
    cols,
    numeric: g.numeric.slice(0, cols),
  };
}

/** The places of the rows of the body in an order by one column; what is no number comes last, as it was. */
export function orderOf(g: Grid, sort: Sort | null): number[] {
  const rows = g.body.map((_, i) => i);
  if (!sort || !g.sortable || !g.numeric[sort.col]) return rows;
  const sign = sort.dir === 'asc' ? 1 : -1;
  const v = g.body.map((r) => numberOf(r.find((c) => c.col === sort.col && c.colSpan === 1)?.text ?? ''));
  return rows.sort((a, b) => {
    const [x, y] = [v[a], v[b]];
    if (x === null || y === null) return Number(x === null) - Number(y === null) || a - b;
    return sign * (x - y) || a - b;
  });
}

/** All rows with a text for every column. A merged cell stands in its first place. */
export function textsOf(g: Grid, order: readonly number[] = orderOf(g, null)): string[][] {
  const line = (r: GridCell[]): string[] => {
    const out = new Array<string>(g.cols).fill('');
    for (const c of r) out[c.col] = c.text;
    return out;
  };
  return [...g.titles, ...(g.heads ? [g.heads] : []), ...order.map((i) => g.body[i])].map(line);
}

/** Text a spreadsheet would take for a formula gets an apostrophe in front; a number is none. */
const harmless = (v: string): string => (/^\s*[=+\-@\t\r]/.test(v) && numberOf(v) === null && !isBlank(v) ? `'${v}` : v);

export const toTabs = (rows: readonly string[][]): string => rows.map((r) => r.map((v) => harmless(v.replace(/[\t\r\n]+/g, ' '))).join('\t')).join('\n');

/** With the mark that tells a spreadsheet it is UTF-8. Several tables have an empty line between them. */
export function toCsv(tables: ReadonlyArray<readonly string[][]>): string {
  const cell = (v: string): string => {
    const s = harmless(v);
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return `\ufeff${tables.map((rows) => rows.map((r) => `${r.map(cell).join(',')}\r\n`).join('')).join('\r\n')}`;
}
