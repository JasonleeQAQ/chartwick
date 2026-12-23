import { COIN_NUMBERS, isCoinNumber } from './coins';
import { FUNDAMENTAL, FUNDAMENTAL_PRESETS, FUNDAMENTAL_RANGES, FUNDAMENTAL_SETS, isFundamental, type FundamentalKind, type FundamentalPreset } from './fundamental';
import { isPoolNumber, POOL_NUMBERS } from './pools';
import { isSum, SUMS } from './sums';
import { isTechnical, TECHNICAL, TECHNICAL_PRESETS, TECHNICAL_RANGES, TECHNICAL_SETS, type TechnicalKind, type TechnicalPreset } from './technical';
import type { StockRow } from './types';

/** Kinds of numbers: how one is written and typed in. */
export type NumberKind = 'price' | 'percent' | 'count' | 'money' | 'ratio' | 'place' | TechnicalKind | FundamentalKind;

export type NumberId = Exclude<
  {
    [K in keyof StockRow]-?: NonNullable<StockRow[K]> extends number ? K : never;
  }[keyof StockRow],
  'at' | 'eps' // the ratio's hint has it
>;
export type WordId = 'symbol' | 'name' | 'sector' | 'industry';
export type SortId = NumberId | WordId;
export type ColumnId = NumberId | 'sector' | 'industry';

export const NUMBERS: Record<NumberId, NumberKind> = {
  price: 'price',
  pct: 'percent',
  chg: 'price',
  gap: 'percent',
  open: 'price',
  high: 'price',
  low: 'price',
  range: 'percent',
  volume: 'count',
  avgVolume: 'count',
  relVolume: 'ratio',
  turnover: 'money',
  cap: 'money',
  pe: 'ratio',
  yearHigh: 'price',
  yearLow: 'price',
  fromHigh: 'percent',
  fromLow: 'percent',
  ...TECHNICAL,
  ...FUNDAMENTAL,
  ...COIN_NUMBERS,
  ...POOL_NUMBERS,
  ...SUMS,
};
export const isNumber = (id: string): id is NumberId => id in NUMBERS;

export const SECTORS = ['tech', 'financials', 'health', 'discretionary', 'communication', 'industrials', 'staples', 'energy', 'utilities', 'materials', 'realestate', 'other'] as const;
/** Of stocks; of the others the kinds they are told apart by, of pools the networks */
export type SectorId = (typeof SECTORS)[number] | 'equity' | 'bonds' | 'commodities' | 'coins' | 'options' | 'leveraged' | 'coin' | 'stable' | 'spot' | 'perp' | 'eth' | 'solana' | 'bsc' | 'base' | 'arbitrum' | 'polygon_pos' | 'sui-network' | 'ton';
export const INDICES = ['500', '400', '600'] as const;

/** Sets of columns with a name */
const COLUMN_SETS = {
  overview: ['price', 'pct', 'volume', 'relVolume', 'cap', 'pe', 'sector'],
  day: ['price', 'pct', 'chg', 'gap', 'open', 'high', 'low', 'range'],
  volume: ['price', 'pct', 'volume', 'avgVolume', 'relVolume', 'turnover'],
  year: ['price', 'pct', 'yearHigh', 'fromHigh', 'yearLow', 'fromLow', 'cap'],
  ...TECHNICAL_SETS,
  ...FUNDAMENTAL_SETS,
} as const satisfies Record<string, readonly ColumnId[]>;
export type ColumnSet = keyof typeof COLUMN_SETS | 'supply';

export interface Condition {
  col: NumberId;
  from?: number;
  to?: number;
}

/** What is asked for and how it is shown; also what a saved screen holds. */
export interface Screen {
  q: string;
  sectors: SectorId[];
  index: string[];
  /** Exchanges, and industries by the names the server has; none for all */
  venues: string[];
  industries: string[];
  /** Id of a watchlist */
  list: string;
  where: Condition[];
  sort: SortId;
  up: boolean;
  cols: ColumnId[];
}

export const EMPTY: Screen = { q: '', sectors: [], index: [], venues: [], industries: [], list: '', where: [], sort: 'cap', up: false, cols: [...COLUMN_SETS.overview] };

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** What is stored may come from another version. */
export function readScreen(raw: unknown, m: Market = STOCKS): Screen {
  const o = (raw ?? {}) as Partial<Record<keyof Screen, unknown>>;
  const where: Condition[] = [];
  for (const x of Array.isArray(o.where) ? (o.where as Array<Partial<Condition> | null>) : []) {
    const c = { col: x?.col as NumberId, from: finite(x?.from), to: finite(x?.to) };
    if (m.numbers.includes(c.col) && (c.from !== undefined || c.to !== undefined) && !where.some((w) => w.col === c.col)) where.push(c);
  }
  const cols = [...new Set(strings(o.cols))].filter((c): c is ColumnId => m.columns.includes(c as ColumnId));
  return {
    q: typeof o.q === 'string' ? o.q.slice(0, 100) : '',
    sectors: m.kinds.filter((s) => strings(o.sectors).includes(s)),
    index: m.indices ? INDICES.filter((i) => strings(o.index).includes(i)) : [],
    venues: m.venues.filter((v) => strings(o.venues).includes(v)),
    industries: m.indices ? [...new Set(strings(o.industries))].slice(0, 40) : m.quotes.filter((x) => strings(o.industries).includes(x)),
    list: typeof o.list === 'string' ? o.list : '',
    where,
    sort: typeof o.sort === 'string' && [...m.columns, 'symbol', 'name'].includes(o.sort) ? (o.sort as SortId) : m.empty.sort,
    up: o.up === true,
    cols: cols.length > 0 ? cols : [...m.empty.cols],
  };
}

/** The part that decides which stocks are listed */
export const isFiltered = (s: Screen): boolean => s.q !== '' || s.sectors.length > 0 || s.index.length > 0 || s.venues.length > 0 || s.industries.length > 0 || s.list !== '' || s.where.length > 0;
export const unfiltered = (s: Screen): Screen => ({ ...s, q: '', sectors: [], index: [], venues: [], industries: [], list: '', where: [] });

/** The columns a reply has only when they are asked for */
export const askedCols = (s: Screen): ColumnId[] => s.cols.filter((c) => isTechnical(c) || isFundamental(c));

export function queryOf(s: Screen, page: { offset: number; limit: number }): string {
  const p = new URLSearchParams({ sort: s.sort, dir: s.up ? 'asc' : 'desc', offset: String(page.offset), limit: String(page.limit) });
  if (s.q.trim()) p.set('q', s.q.trim());
  if (s.sectors.length > 0) p.set('sector', s.sectors.join(','));
  if (s.index.length > 0) p.set('index', s.index.join(','));
  if (s.venues.length > 0) p.set('venue', s.venues.join(','));
  for (const x of s.industries) p.append('industry', x);
  if (s.list) p.set('list', s.list);
  const cols = askedCols(s);
  if (cols.length > 0) p.set('cols', cols.join(','));
  for (const w of s.where) p.append('f', `${w.col}:${w.from ?? ''}:${w.to ?? ''}`);
  return p.toString();
}

export type PresetId = 'gainers' | 'losers' | 'active' | 'unusual' | 'gapUp' | 'gapDown' | 'nearHigh' | 'nearLow' | 'cheap' | 'largest' | 'volatile' | TechnicalPreset | FundamentalPreset | CoinPreset;
export type CoinPreset = 'weekUp' | 'weekDown' | 'nearTop' | 'newest' | 'busiest';
export type Preset = Pick<Screen, 'where' | 'sort' | 'up'> & { cols: ColumnSet };

/** Screens to begin with. The small ones are left out where they would fill the top of the list. */
export const PRESETS: Record<Exclude<PresetId, CoinPreset>, Preset> = {
  largest: { where: [], sort: 'cap', up: false, cols: 'overview' },
  gainers: { where: [{ col: 'pct', from: 0 }], sort: 'pct', up: false, cols: 'overview' },
  losers: { where: [{ col: 'pct', to: 0 }], sort: 'pct', up: true, cols: 'overview' },
  active: { where: [], sort: 'turnover', up: false, cols: 'volume' },
  unusual: { where: [{ col: 'relVolume', from: 1 }], sort: 'relVolume', up: false, cols: 'volume' },
  gapUp: { where: [{ col: 'gap', from: 1 }], sort: 'gap', up: false, cols: 'day' },
  gapDown: { where: [{ col: 'gap', to: -1 }], sort: 'gap', up: true, cols: 'day' },
  nearHigh: { where: [{ col: 'fromHigh', from: -3 }], sort: 'fromHigh', up: false, cols: 'year' },
  nearLow: { where: [{ col: 'fromLow', to: 5 }], sort: 'fromLow', up: true, cols: 'year' },
  volatile: { where: [], sort: 'range', up: false, cols: 'day' },
  cheap: { where: [{ col: 'pe', to: 12 }, { col: 'cap', from: 1e10 }], sort: 'pe', up: true, cols: 'overview' },
  ...(FUNDAMENTAL_PRESETS as Record<FundamentalPreset, Preset>),
  ...(TECHNICAL_PRESETS as Record<TechnicalPreset, Preset>),
};

/** What the pages know of a market: its columns, kinds and screens */
export interface Market {
  /** Columns that can be a condition */
  numbers: readonly NumberId[];
  columns: readonly ColumnId[];
  sets: Partial<Record<ColumnSet, readonly ColumnId[]>>;
  presets: Partial<Record<PresetId, Preset>>;
  kinds: readonly SectorId[];
  /** Exchanges its members are listed on */
  venues: readonly string[];
  /** Whether its members are in an index, and of an industry */
  indices: boolean;
  /** What pairs are priced in, which is their `industry` */
  quotes: readonly string[];
  empty: Screen;
}

const NUMBER_IDS = (Object.keys(NUMBERS) as NumberId[]).filter((id) => !isCoinNumber(id) && !isPoolNumber(id) && !isSum(id));
export const STOCKS: Market = { numbers: NUMBER_IDS, columns: [...NUMBER_IDS, 'sector', 'industry'], sets: COLUMN_SETS, presets: PRESETS, kinds: SECTORS, venues: ['NASDAQ', 'NYSE', 'AMEX'], indices: true, quotes: [], empty: EMPTY };

export const presetIds = (m: Market = STOCKS): PresetId[] => Object.keys(m.presets) as PresetId[];
export const setIds = (m: Market): ColumnSet[] => Object.keys(m.sets) as ColumnSet[];
export const presetScreen = (id: PresetId, m: Market = STOCKS): Screen => {
  const p = m.presets[id];
  if (!p) return m.empty;
  return { ...m.empty, where: p.where.map((w) => ({ ...w })), sort: p.sort, up: p.up, cols: [...(m.sets[p.cols] ?? m.empty.cols)] };
};

/** Choices offered for a condition, [from, to] */
export const RANGES: Partial<Record<NumberId, ReadonlyArray<readonly [number | undefined, number | undefined]>>> = {
  price: [[undefined, 10], [10, 50], [50, 200], [200, undefined]],
  pct: [[0, undefined], [2, undefined], [5, undefined], [undefined, 0], [undefined, -2], [undefined, -5]],
  gap: [[1, undefined], [3, undefined], [undefined, -1], [undefined, -3]],
  range: [[2, undefined], [5, undefined], [undefined, 1]],
  volume: [[1e6, undefined], [1e7, undefined], [5e7, undefined]],
  avgVolume: [[1e6, undefined], [1e7, undefined], [undefined, 1e6]],
  relVolume: [[1, undefined], [1.5, undefined], [2, undefined], [undefined, 0.5]],
  turnover: [[1e8, undefined], [1e9, undefined], [5e9, undefined]],
  cap: [[2e11, undefined], [1e10, 2e11], [2e9, 1e10]],
  pe: [[undefined, 15], [15, 25], [25, 50], [50, undefined]],
  fromHigh: [[-3, undefined], [-10, undefined], [undefined, -20], [undefined, -50]],
  fromLow: [[undefined, 5], [undefined, 20], [100, undefined]],
  ...TECHNICAL_RANGES,
  ...FUNDAMENTAL_RANGES,
  age: [[undefined, 30], [undefined, 90], [undefined, 365], [1000, undefined]],
  rank: [[undefined, 100], [undefined, 300], [2, undefined]],
  pct1h: [[1, undefined], [undefined, -1]],
  pct7d: [[0, undefined], [10, undefined], [undefined, 0], [undefined, -10]],
  pct30d: [[0, undefined], [25, undefined], [undefined, 0], [undefined, -25]],
  pct1y: [[0, undefined], [100, undefined], [undefined, 0], [undefined, -50]],
  liquidity: [[5e4, undefined], [1e6, undefined], [1e7, undefined]],
  trades: [[1000, undefined], [10_000, undefined]],
  buyers: [[100, undefined], [1000, undefined]],
  sellers: [[100, undefined], [1000, undefined]],
  pct6h: [[0, undefined], [5, undefined], [undefined, 0], [undefined, -5]],
  fromTop: [[-10, undefined], [-30, undefined], [undefined, -70], [undefined, -90]],
};

const UNITS: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9, T: 1e12, 千: 1e3, 万: 1e4, 亿: 1e8, 万亿: 1e12 };

/** '10B', '1.5 亿', '-3%', '2,000' → a number; undefined for nothing, null for what is none. */
export function parseNumber(text: string): number | undefined | null {
  const s = text.replace(/[\s,$%]/g, '').replace('−', '-');
  if (!s) return undefined;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(万亿|[KMBT千万亿])?$/i.exec(s);
  if (!m) return null;
  return Number(m[1]) * (m[2] ? UNITS[m[2].toUpperCase()] : 1);
}

/** 2.5e9 → '2.5B', for a field and for the name of a condition */
export function shortNumber(v: number): string {
  for (const [unit, size] of [['T', 1e12], ['B', 1e9], ['M', 1e6], ['K', 1e4]] as const) {
    if (Math.abs(v) >= size) {
      const by = unit === 'K' ? 1e3 : size;
      return `${Number((v / by).toFixed(3))}${unit}`;
    }
  }
  return String(Number(v.toFixed(4)));
}

/** '≥ 10B', '15 – 25' */
export function rangeText(c: Pick<Condition, 'from' | 'to'>, kind: NumberKind): string {
  const one = (v: number): string => shortNumber(v) + (['percent', 'span', 'part', 'growth'].includes(kind) ? '%' : '');
  if (c.from !== undefined && c.to !== undefined) return `${one(c.from)} – ${one(c.to)}`;
  return c.from !== undefined ? `≥ ${one(c.from)}` : `≤ ${one(c.to ?? 0)}`;
}

export const withCondition = (s: Screen, c: Condition): Screen => {
  const rest = s.where.filter((w) => w.col !== c.col);
  if (c.from === undefined && c.to === undefined) return { ...s, where: rest };
  const at = s.where.findIndex((w) => w.col === c.col);
  return { ...s, where: at < 0 ? [...rest, c] : s.where.map((w, i) => (i === at ? c : w)) };
};
