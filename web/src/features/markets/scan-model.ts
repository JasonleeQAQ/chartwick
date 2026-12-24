import { formatPrice, formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import type { StockRow } from './types';

/** `/api/scans`: an indicator worked out for many symbols. */
export interface ScanColumn {
  /** `p3`, `s0`, `a1`: a plot, a shape, an alert condition */
  key: string;
  kind: 'number' | 'signal';
  title: string;
  format?: string;
  precision?: number;
}
export interface ScanRow {
  symbol: string;
  name?: string;
  /** The last bar */
  t: number;
  bars: number;
  price: number;
  /** The close of the bar before */
  prev?: number;
  pct?: number;
  volume: number;
  /** Of each column on the last bar; of a signal how many bars ago it was there */
  v: Array<number | null>;
  /** The same on the bar before, of numbers */
  w: Array<number | null>;
}
export interface ScanReply {
  id: string;
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  /** A strategy test goes first. */
  waits?: boolean;
  done: number;
  total: number;
  seq: number;
  at: number;
  title: string;
  format?: string;
  precision: number;
  columns: ScanColumn[];
  from: number;
  rows: ScanRow[];
  noBars?: number;
  failed?: number;
  failedAs?: string;
  /** …Zh: the same in Chinese, see said() */
  failedAsZh?: string;
  notes?: string[];
  error?: string;
  detail?: string;
  detailZh?: string;
}

/** What is run over what */
export interface ScanSetup {
  id: string;
  name: string;
  inputs?: Record<string, unknown>;
  tf: '1D' | '1W';
  /** Id of a watchlist, or '' for the largest stocks */
  list: string;
  first: number;
}
export const FIRSTS = [100, 200, 500, 1000, 1500] as const;
export const SCAN_TFS = ['1D', '1W'] as const;
export const NO_SETUP: ScanSetup = { id: '', name: '', tf: '1D', list: '', first: 500 };

/** `up` and `down`: it crossed the other one on the last bar. `within`: a signal on one of the last `a` bars. */
export const NUMBER_OPS = ['above', 'below', 'between', 'up', 'down', 'known'] as const;
export type ScanOp = (typeof NUMBER_OPS)[number] | 'within';
export interface ScanCondition {
  col: string;
  op: ScanOp;
  /** A number, or the key of another column */
  a?: number | string;
  b?: number;
}

/** How the result of one indicator is shown */
export interface ScanLook {
  where: ScanCondition[];
  sort: string;
  up: boolean;
  /** Keys of the columns; without it those that differ from stock to stock */
  cols?: string[];
}
export const NO_LOOK: ScanLook = { where: [], sort: '', up: false };

/** What every stock has beside the columns of the indicator */
export const PRICE_COLUMNS = ['price', 'pct', 'volume'] as const;
const isPrice = (key: string): boolean => PRICE_COLUMNS.some((k) => k === key);
const KEY = /^(price|pct|volume|[psa]\d+)$/;

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const isKey = (v: unknown): v is string => typeof v === 'string' && KEY.test(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** What is stored may come from another version. */
export function readSetup(raw: unknown): ScanSetup {
  const o = record(raw);
  if (!text(o.id)) return { ...NO_SETUP, tf: o.tf === '1W' ? '1W' : '1D', list: text(o.list), first: FIRSTS.find((n) => n === o.first) ?? NO_SETUP.first };
  const inputs = record(o.inputs);
  return {
    id: text(o.id),
    name: text(o.name) || text(o.id),
    ...(Object.keys(inputs).length > 0 ? { inputs } : {}),
    tf: o.tf === '1W' ? '1W' : '1D',
    list: text(o.list),
    first: FIRSTS.find((n) => n === o.first) ?? NO_SETUP.first,
  };
}

export function readCondition(raw: unknown): ScanCondition | null {
  const { col, op, a, b } = record(raw);
  if (!isKey(col)) return null;
  switch (op) {
    case 'above':
    case 'below':
    case 'up':
    case 'down':
      return finite(a) || (isKey(a) && a !== col) ? { col, op, a } : null;
    case 'between':
      return finite(a) && finite(b) ? { col, op, a: Math.min(a, b), b: Math.max(a, b) } : null;
    case 'known':
      return { col, op };
    case 'within':
      return finite(a) && a >= 1 ? { col, op, a: Math.round(a) } : null;
  }
  return null;
}

export function readLook(raw: unknown): ScanLook {
  const o = record(raw);
  const cols = Array.isArray(o.cols) ? o.cols.filter(isKey) : [];
  return {
    where: Array.isArray(o.where) ? o.where.flatMap((c) => readCondition(c) ?? []) : [],
    sort: isKey(o.sort) || o.sort === 'symbol' ? (o.sort as string) : '',
    up: o.up === true,
    ...(cols.length > 0 ? { cols: [...new Set(cols)] } : {}),
  };
}

type Columns = readonly ScanColumn[];

/** A column's value on the last bar, or with `before` on the one before that */
export function valueOf(cols: Columns, r: ScanRow, key: string, before = false): number | null {
  if (key === 'price') return before ? (r.prev ?? null) : r.price;
  if (isPrice(key)) return before ? null : (r[key as 'pct' | 'volume'] ?? null);
  const i = cols.findIndex((c) => c.key === key);
  return i < 0 ? null : ((before ? r.w : r.v)[i] ?? null);
}

/** Whether a stock meets a condition; null when a value for it is missing. */
export function meets(cols: Columns, r: ScanRow, c: ScanCondition): boolean | null {
  const now = valueOf(cols, r, c.col);
  if (c.op === 'known') return now !== null;
  // Not there on any bar is an answer, too.
  if (c.op === 'within') return now !== null && now < Number(c.a);
  const other = (before: boolean): number | null => (typeof c.a === 'string' ? valueOf(cols, r, c.a, before) : (c.a ?? null));
  const limit = other(false);
  if (now === null || limit === null) return null;
  switch (c.op) {
    case 'above':
      return now > limit;
    case 'below':
      return now < limit;
    case 'between':
      return now >= limit && now <= (c.b ?? Infinity);
  }
  const was = valueOf(cols, r, c.col, true);
  const limitWas = other(true);
  if (was === null || limitWas === null) return null;
  return c.op === 'up' ? was <= limitWas && now > limit : was >= limitWas && now < limit;
}

/** The rows that meet all conditions, in order, and how many have no value for one of them. */
export function choose(cols: Columns, rows: readonly ScanRow[], look: ScanLook): { rows: ScanRow[]; unknown: number } {
  // A condition on a column the script no longer has cannot be asked.
  const where = look.where.filter((c) => [c.col, c.a].every((k) => typeof k !== 'string' || isPrice(k) || cols.some((x) => x.key === k)));
  let unknown = 0;
  const out = rows.filter((r) => {
    const said = where.map((c) => meets(cols, r, c));
    if (said.includes(false)) return false;
    if (said.includes(null)) {
      unknown++;
      return false;
    }
    return true;
  });
  const { sort, up } = look;
  if (sort === 'symbol') out.sort((a, b) => a.symbol.localeCompare(b.symbol) * (up ? 1 : -1));
  else if (sort) {
    const key = new Map(out.map((r) => [r, valueOf(cols, r, sort)]));
    // What is not known comes last, whichever way it is sorted.
    out.sort((a, b) => {
      const [x, y] = [key.get(a) ?? null, key.get(b) ?? null];
      return x === null || y === null ? Number(x === null) - Number(y === null) : (x - y) * (up ? 1 : -1);
    });
  }
  return { rows: out, unknown };
}

const MOST_SHOWN = 8;
/** The columns that are shown: those chosen, or the first of those that say something. */
export function shownColumns(cols: Columns, rows: readonly ScanRow[], look: ScanLook): string[] {
  const has = (k: string): boolean => isPrice(k) || cols.some((c) => c.key === k);
  if (look.cols) return look.cols.filter(has);
  const telling = cols.filter((c, i) => {
    if (rows.length < 5) return true;
    const first = rows[0].v[i];
    return rows.some((r) => r.v[i] !== first);
  });
  return ['price', 'pct', ...(telling.length > 0 ? telling : cols).slice(0, MOST_SHOWN).map((c) => c.key)];
}

/** A plot without a name is called by its number; a second one of the same name gets one. */
export function columnName(cols: Columns, key: string): string {
  if (isPrice(key) || key === 'symbol') return t(`mkt.col.${key}`);
  const c = cols.find((x) => x.key === key);
  if (!c) return key;
  const n = Number(key.slice(1)) + 1;
  const name = c.title.trim();
  if (!name || name === 'Plot') return t(`scan.unnamed.${key[0]}`, { n });
  const before = cols.slice(0, cols.indexOf(c)).filter((x) => x.title.trim() === name).length;
  return before > 0 ? `${name} (${before + 1})` : name;
}

const DASH = '—';
type Format = Pick<ScanReply, 'format' | 'precision'>;

export function valueText(cols: Columns, look: Format, key: string, v: number | null | undefined, tf: string): string {
  if (v === null || v === undefined) return DASH;
  if (key === 'price') return formatPrice(v);
  if (key === 'pct') return `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
  if (key === 'volume') return formatVolume(v);
  const c = cols.find((x) => x.key === key);
  if (c?.kind === 'signal') return v === 0 ? t(`scan.now.${tf}`) : t(`scan.ago.${tf}`, { n: v });
  const format = c?.format || look.format;
  if (format === 'volume') return formatVolume(v);
  const precision = c?.precision ?? look.precision;
  const number = precision >= 0 ? formatPrice(v, precision) : formatPrice(v);
  return format === 'percent' ? `${number}%` : number;
}

/** A condition in words, without the name of its column */
export function conditionWords(cols: Columns, c: ScanCondition, tf: string): string {
  const side = typeof c.a === 'string' ? columnName(cols, c.a) : String(c.a ?? '');
  if (c.op === 'within') return c.a === 1 ? t(`scan.now.${tf}`) : t(`scan.within.${tf}`, { n: c.a ?? 1 });
  if (c.op === 'between') return `${side} – ${c.b}`;
  return c.op === 'known' ? t('scan.op.known') : `${t(`scan.sign.${c.op}`)} ${side}`;
}

/** A row the table and its menus take, as the other pages have them */
export interface ScannedRow extends StockRow {
  scan: ScanRow;
}
export const asRow = (r: ScanRow): ScannedRow => ({ symbol: r.symbol, name: r.name ?? '', price: r.price, pct: r.pct, volume: r.volume, scan: r });

/** In the little room beside the chart the change of the day and what was asked for come first. */
export function sideColumns(cols: readonly string[], look: Pick<ScanLook, 'where' | 'sort'>): string[] {
  const first = ['pct', ...look.where.map((w) => w.col), look.sort].filter((c) => cols.includes(c));
  return [...new Set([...first, ...cols])];
}
