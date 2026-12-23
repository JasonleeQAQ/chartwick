import { prefs } from '../../core/store';
import { TECHNICAL_IDS, type TechnicalId } from '../../features/markets/technical';
import { GROUPS, type Group } from './arrange';

/** What comes with a price */
export const PRICES = ['last', 'abs', 'chg', 'vol', 'ext'] as const;
export type PriceColumn = (typeof PRICES)[number];
export const FUNDAMENTALS = ['cap', 'pe', 'relVolume', 'turnover', 'fromHigh', 'fromLow'] as const;
/** Out of the tables of the market. The names of candle patterns are too long for a list. */
export type FigureId = (typeof FUNDAMENTALS)[number] | Exclude<TechnicalId, 'candles'>;
export const FIGURES: readonly FigureId[] = [...FUNDAMENTALS, ...TECHNICAL_IDS.filter((id) => id !== 'candles')];
export const isFigure = (id: string): id is FigureId => FIGURES.some((f) => f === id);
export type ColumnId = PriceColumn | FigureId;
export const COLUMNS: readonly ColumnId[] = [...PRICES, ...FIGURES];
export const PARTS = ['logo', 'code', 'name', 'status'] as const;
export type Part = (typeof PARTS)[number];

export const WIDTH = { min: 44, max: 240, symbol: 76, logo: 24, of: { last: 74, abs: 64, chg: 62, vol: 62, ext: 112 } satisfies Record<PriceColumn, number> };
export const widthOf = (id: ColumnId): number => (isFigure(id) ? (id.startsWith('rating') ? 80 : 66) : WIDTH.of[id]);

export interface ViewSettings {
  /** Shown columns, always in the order of COLUMNS */
  cols: ColumnId[];
  widths: Partial<Record<ColumnId, number>>;
  group: Group;
  /** One line for each symbol; else a card of two */
  table: boolean;
  /** Parts of a row, for each of the two views */
  line: Part[];
  card: Part[];
}

const KEY = 'watch.view';
const START: ViewSettings = { cols: ['last', 'chg'], widths: {}, group: 'section', table: true, line: ['logo', 'code', 'status'], card: ['logo', 'code', 'name', 'status'] };

const some = <T extends string>(all: readonly T[], v: unknown, or: T[]): T[] => (Array.isArray(v) ? all.filter((x) => v.includes(x)) : or);

/** What is stored may come from another version. */
export function readView(raw: unknown): ViewSettings {
  const o = (raw ?? {}) as Partial<Record<keyof ViewSettings, unknown>>;
  const widths = Object.entries((o.widths ?? {}) as Record<string, unknown>).flatMap(([k, v]) =>
    COLUMNS.includes(k as ColumnId) && typeof v === 'number' ? [[k, Math.round(Math.max(WIDTH.min, Math.min(WIDTH.max, v)))]] : [],
  );
  return {
    cols: some(COLUMNS, o.cols, START.cols),
    widths: Object.fromEntries(widths) as ViewSettings['widths'],
    group: GROUPS.find((g) => g === o.group) ?? 'section',
    table: o.table !== false,
    line: some(PARTS, o.line, START.line),
    card: some(PARTS, o.card, START.card),
  };
}

const read = (): ViewSettings => readView(prefs.get<unknown>(KEY, undefined));

export const viewSettings = {
  get: read,
  set: (part: Partial<ViewSettings>): void => prefs.set(KEY, { ...read(), ...part }),
  parts: (s: ViewSettings = read()): Part[] => (s.table ? s.line : s.card),
  /** Shows a part of the rows or hides it. A row is never without a name. */
  toggle(part: Part): void {
    const s = viewSettings.get();
    const now = viewSettings.parts(s);
    let next = now.includes(part) ? now.filter((p) => p !== part) : [...now, part];
    if (!next.includes('code') && !next.includes('name')) next = [...next, part === 'code' ? 'name' : 'code'];
    viewSettings.set(s.table ? { line: next } : { card: next });
  },
};
