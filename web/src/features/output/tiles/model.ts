import { formatPrice, formatVolume } from '../../../core/format';
import { formatClock, formatDate, formatDateTime, type TimeStyle } from '../../../core/time';
import type { TileCell, TileChart, TileFormat, TileObject, TileTable } from '../../../net/types';
import { isBlank, type Sort } from '../model';

/** How the page writes numbers: the decimals of the chart's symbol, and its clock and dates */
export interface TileStyle {
  decimals: number;
  time: TimeStyle;
}

/** A number with all its digits, but without the noise after the fifteenth */
export const plain = (v: number): string => String(Number(v.toPrecision(15)));

export function written(v: number, format: TileFormat, decimals: number, time: TimeStyle): string {
  switch (format) {
    case 'price':
      return formatPrice(v, decimals);
    case 'volume':
      return formatVolume(v);
    case 'percent':
      return `${formatPrice(v, 2)}%`;
    case 'date':
      return formatDate(v / 1000, time);
    case 'time':
      return formatClock(v / 1000, time);
    case 'datetime':
      return formatDateTime(v / 1000, time);
  }
}

/** What a cell of a table shows. Times are in UTC, whatever the zone of the chart: a script that wants another writes them as text. */
export function cellText(c: TileCell | undefined, format: TileFormat | undefined, style: TileStyle): string {
  if (!c) return '';
  if (c.na) return '∅';
  if (c.v === undefined) return c.text ?? '';
  return format ? written(c.v, format, style.decimals, { ...style.time, zone: 'UTC' }) : plain(c.v);
}

export type TileRow = Array<TileCell | undefined>;

export function rowsOf(t: TileTable): TileRow[] {
  const rows = Array.from({ length: t.rows }, (): TileRow => new Array<TileCell | undefined>(t.cols).fill(undefined));
  for (const c of t.cells) if (c.row < t.rows && c.col < t.cols) rows[c.row][c.col] = c;
  return rows;
}

/** The columns to be seen: `own` says otherwise than the script. Never none. */
export function columnsOf(t: TileTable, own: ReadonlyMap<number, boolean>): number[] {
  const all = Array.from({ length: t.cols }, (_, i) => i);
  const seen = all.filter((i) => own.get(i) ?? !t.heads?.[i]?.hidden);
  return seen.length > 0 ? seen : all.slice(0, 1);
}

/** Rows by what the cells of a column are, not by how that is written: numbers, then texts; what is empty last. */
export function orderBy(rows: readonly TileRow[], sort: Sort | null): number[] {
  const order = rows.map((_, i) => i);
  if (!sort) return order;
  const sign = sort.dir === 'asc' ? 1 : -1;
  const rank = (c: TileCell | undefined): number => (c?.v !== undefined ? 0 : !c || c.na || isBlank(c.text ?? '') ? 2 : 1);
  return order.sort((a, b) => {
    const [x, y] = [rows[a][sort.col], rows[b][sort.col]];
    const [p, q] = [rank(x), rank(y)];
    if (p !== q) return p === 2 || q === 2 ? p - q : sign * (p - q);
    const d = p === 0 ? (x?.v ?? 0) - (y?.v ?? 0) : p === 1 ? (x?.text ?? '').localeCompare(y?.text ?? '', undefined, { numeric: true }) : 0;
    return sign * d || a - b;
  });
}

/** The first click on a head puts words from A, and numbers from the largest. */
export function nextSort(now: Sort | null, col: number, rows: readonly TileRow[]): Sort | null {
  const first = rows.some((r) => r[col]?.v !== undefined) ? 'desc' : 'asc';
  if (now?.col !== col) return { col, dir: first };
  return now.dir === first ? { col, dir: first === 'asc' ? 'desc' : 'asc' } : null;
}

export function tableTexts(t: TileTable, rows: readonly TileRow[], order: readonly number[], cols: readonly number[], style: TileStyle): string[][] {
  const { heads } = t;
  const body = order.map((i) => cols.map((c) => cellText(rows[i][c], heads?.[c]?.format, style)));
  return heads ? [cols.map((c) => heads[c].title), ...body] : body;
}

export const xText = (c: TileChart, v: number, style: TileStyle): string => (c.xFormat ? written(v, c.xFormat, 0, style.time) : plain(v));
export const yText = (c: TileChart, v: number, style: TileStyle): string => written(v, c.yFormat, c.precision, style.time);

/** A row for each x value, a column for each plot */
export function chartTexts(o: TileObject, c: TileChart, style: TileStyle): string[][] {
  const names = c.plots.map((p, i) => p.title || (c.plots.length > 1 ? `${o.title} ${i + 1}` : o.title));
  return [['x', ...names], ...c.x.map((x, i) => [xText(c, x, style), ...c.plots.map((p) => (typeof p.y[i] === 'number' ? plain(p.y[i]) : ''))])];
}
