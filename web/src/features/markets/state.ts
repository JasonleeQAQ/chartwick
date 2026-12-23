import type { Unsub } from '../../core/events';
import { prefs } from '../../core/store';
import { market, type MarketId } from './market';
import { queryOf, readScreen, type Screen, type SectorId } from './model';

/** Each market has its own; the stocks' was there first and has the plain name. */
const keyOf = (name: string): string => (market.id === 'stocks' ? `markets.${name}` : `markets.${name}.${market.id}`);

/** The screener of the market that is shown, as it stands: the same on every device. */
export const screen = {
  get: (): Screen => readScreen(prefs.get<unknown>(keyOf('screen'), undefined), market.now),
  set: (part: Partial<Screen>): void => prefs.set(keyOf('screen'), { ...screen.get(), ...part }),
  /** For a view, which is made anew for another market */
  on: (fn: () => void): Unsub => prefs.on(keyOf('screen'), fn),
};

export const HEAT_COLORS = ['pct', 'gap', 'relVolume', 'fromHigh', 'pct1h', 'pct7d', 'pct30d', 'pct1y', 'fromTop'] as const;
export type HeatColor = (typeof HEAT_COLORS)[number];
export const HEAT_PALETTES = ['classic', 'safe', 'mono'] as const;

export interface Heat {
  /** `screen`: what the screener lists */
  set: '500' | '100' | '300' | '1000' | 'all' | 'noStable' | 'noBitcoin' | 'screen';
  size: 'cap' | 'turnover' | 'volume' | 'diluted' | 'equal';
  color: HeatColor;
  group: 'sector' | 'none';
  palette: (typeof HEAT_PALETTES)[number];
  /** What is written on a tile */
  title: 'code' | 'name' | 'none';
  value: 'color' | 'price' | 'size' | 'none';
  /** The change with the full colour, by what the colour tells */
  spans: Partial<Record<HeatColor, number>>;
  /** The only sector shown */
  only: SectorId | '';
}
export type HeatPart = 'set' | 'size' | 'color' | 'group' | 'palette' | 'title' | 'value';
type Parts = { readonly [P in HeatPart]: readonly Heat[P][] };

const TILE = { title: ['code', 'name', 'none'], value: ['color', 'price', 'size', 'none'] } as const;

/** What there is to choose from; the first is what a market begins with. */
const PARTS: Record<MarketId, Parts> = {
  stocks: { set: ['500', '100', '300', '1000', 'all', 'screen'], size: ['cap', 'turnover', 'volume', 'equal'], color: ['pct', 'gap', 'relVolume', 'fromHigh'], group: ['sector', 'none'], palette: HEAT_PALETTES, ...TILE },
  funds: { set: ['300', '100', '1000', 'all', 'screen'], size: ['cap', 'turnover', 'volume', 'equal'], color: ['pct', 'gap', 'relVolume', 'fromHigh'], group: ['sector', 'none'], palette: HEAT_PALETTES, ...TILE },
  coins: { set: ['100', 'noStable', 'noBitcoin', '300', 'all', 'screen'], size: ['cap', 'turnover', 'diluted', 'equal'], color: ['pct', 'pct1h', 'pct7d', 'pct30d', 'pct1y', 'fromTop'], group: ['none', 'sector'], palette: HEAT_PALETTES, ...TILE },
};
export const heatParts = (): Parts => PARTS[market.id];
export const HEAT_PART_IDS: readonly HeatPart[] = ['set', 'size', 'color', 'group', 'palette', 'title', 'value'];

/** Choices for the end of the scale; the first is the one to begin with. */
export const SPANS: Record<HeatColor, readonly number[]> = {
  pct: [3, 1, 2, 5, 10],
  gap: [2, 1, 3, 5],
  relVolume: [2, 1, 3, 5],
  fromHigh: [40, 20, 60],
  pct1h: [1, 0.5, 2, 5],
  pct7d: [10, 5, 20, 40],
  pct30d: [25, 10, 50],
  pct1y: [100, 50, 200],
  fromTop: [90, 50, 70],
};
/** Counted down from a peak: never above 0 */
export const isDepth = (c: HeatColor): boolean => c === 'fromHigh' || c === 'fromTop';

const pick = <T extends string>(all: readonly T[], v: unknown): T => all.find((x) => x === v) ?? all[0];

/** What is stored may come from another version. */
export function readHeat(raw: unknown): Heat {
  const o = (raw ?? {}) as Partial<Record<keyof Heat, unknown>>;
  const spans = (o.spans ?? {}) as Partial<Record<HeatColor, unknown>>;
  const p = heatParts();
  return {
    set: pick(p.set, o.set),
    size: pick(p.size, o.size),
    color: pick(p.color, o.color),
    group: pick(p.group, o.group),
    palette: pick(p.palette, o.palette),
    title: pick(p.title, o.title),
    value: pick(p.value, o.value),
    spans: Object.fromEntries(HEAT_COLORS.flatMap((c) => (SPANS[c].includes(spans[c] as number) ? [[c, spans[c]]] : []))),
    only: market.now.kinds.find((s) => s === o.only) ?? '',
  };
}

export const heat = {
  get: (): Heat => readHeat(prefs.get<unknown>(keyOf('heat'), undefined)),
  set: (part: Partial<Heat>): void => prefs.set(keyOf('heat'), { ...heat.get(), ...part }),
  on: (fn: () => void): Unsub => prefs.on(keyOf('heat'), fn),
};
export const spanOf = (h: Heat): number => h.spans[h.color] ?? SPANS[h.color][0];

/** Which rows the heatmap has, as a question to the server */
export function heatQuery(set: Heat['set']): string {
  if (set === 'screen') return queryOf({ ...screen.get(), sort: 'cap', up: false, cols: [] }, { offset: 0, limit: 2000 });
  const limit = set === '500' || set === 'all' ? 2000 : set === 'noStable' || set === 'noBitcoin' ? 100 : set;
  const more = { 500: '&index=500', noStable: '&sector=coin', noBitcoin: '&f=rank:2:' }[set as string] ?? '';
  return `sort=cap&dir=desc&offset=0&classes=one&limit=${limit}${more}`;
}

/** The least size of what is in the lists of movers, in dollars */
export const FLOORS: Record<MarketId, readonly number[]> = { stocks: [0, 2e9, 1e10, 5e10, 2e11], funds: [0, 1e8, 1e9, 1e10], coins: [0, 1e8, 1e9, 1e10] };
/** The ends of the list of coins are of ones hardly anybody trades. */
const BEGIN: Record<MarketId, number> = { stocks: 0, funds: 0, coins: 1e8 };
export const floor = {
  get: (): number => FLOORS[market.id].find((v) => v === prefs.get<unknown>(keyOf('floor'), undefined)) ?? BEGIN[market.id],
  set: (v: number): void => prefs.set(keyOf('floor'), v),
  on: (fn: () => void): Unsub => prefs.on(keyOf('floor'), fn),
};

/** Whether the conditions above the table are put away, on every device */
export const barHidden = {
  get: (): boolean => prefs.get<unknown>('markets.barHidden', false) === true,
  set: (v: boolean): void => prefs.set('markets.barHidden', v),
  on: (fn: () => void): Unsub => prefs.on('markets.barHidden', fn),
};

const RECENT = 5;
/** The screens opened last, as `preset:gainers` or the id of a saved one; the newest first */
export const recentIds = {
  get: (): string[] => {
    const v = prefs.get<unknown>(keyOf('recent'), []);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT) : [];
  },
  add: (id: string): void => prefs.set(keyOf('recent'), [id, ...recentIds.get().filter((x) => x !== id)].slice(0, RECENT)),
  clear: (): void => prefs.set(keyOf('recent'), []),
};
