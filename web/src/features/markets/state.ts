import type { Unsub } from '../../core/events';
import { deepEqual } from '../../core/equal';
import { prefs } from '../../core/store';
import { History } from './history';
import { market, type MarketId } from './market';
import { isAbroad, isTableOnly, type TableOnly } from './tabs';
import { queryOf, readScreen, type Screen, type SectorId } from './model';
import { isExtended } from './extended';
import { isSum, type SumId } from './sums';
import { isTechnical } from './technical';

/** Each market has its own; the stocks' was there first and has the plain name. */
const keyOf = (name: string): string => (market.id === 'stocks' ? `markets.${name}` : `markets.${name}.${market.id}`);
export const marketKey = keyOf;

const touching = new Set<() => void>();
/** After the user has changed or opened a screen on this page; not after another device has */
export function onTouched(fn: () => void): Unsub {
  touching.add(fn);
  return () => void touching.delete(fn);
}
const touched = (): void => touching.forEach((f) => f());

/** With what it was opened as */
interface Step {
  screen: Screen;
  id: string;
}
/** Of this page load; one for each market */
const steps: Record<MarketId, History<Step>> = { stocks: new History(), hk: new History(), cn: new History(), jp: new History(), funds: new History(), coins: new History(), pairs: new History(), pools: new History() };
const step = (): Step => ({ screen: screen.get(), id: screen.id });
const put = (s: Step | undefined): void => {
  if (!s) return;
  prefs.set(keyOf('current'), s.id);
  prefs.set(keyOf('screen'), s.screen);
  touched();
};

/** The screener of the market that is shown, as it stands: the same on every device. */
export const screen = {
  get: (): Screen => readScreen(prefs.get<unknown>(keyOf('screen'), undefined), market.now),
  set(part: Partial<Screen>): void {
    const now = step();
    const next = { ...now.screen, ...part };
    if (deepEqual(next, now.screen)) return;
    steps[market.id].push(now, deepEqual({ ...next, q: '' }, { ...now.screen, q: '' }) ? 'q' : '');
    prefs.set(keyOf('screen'), next);
    touched();
  },
  /** What it was opened as: the id of a saved one, `preset:gainers`, or '' */
  get id(): string {
    const v = prefs.get<unknown>(keyOf('current'), '');
    return typeof v === 'string' ? v : '';
  },
  open(next: Screen, id: string): void {
    const now = step();
    if (id !== now.id || !deepEqual(next, now.screen)) steps[market.id].push(now);
    put({ screen: next, id });
  },
  /** It has this name from now on, and stays what it is. */
  named: (id: string): void => prefs.set(keyOf('current'), id),
  get canUndo(): boolean {
    return steps[market.id].canUndo;
  },
  get canRedo(): boolean {
    return steps[market.id].canRedo;
  },
  undo: (): void => put(steps[market.id].undo(step())),
  redo: (): void => put(steps[market.id].redo(step())),
  onId: (fn: () => void): Unsub => prefs.on(keyOf('current'), fn),
  /** For a view, which is made anew for another market */
  on: (fn: () => void): Unsub => prefs.on(keyOf('screen'), fn),
};

export const HEAT_COLORS = ['pct', 'perfW', 'perfM', 'perf3M', 'perf6M', 'perfYtd', 'perfY', 'gap', 'extPct', 'relVolume', 'volatW', 'volatM', 'fromHigh', 'pct60m', 'pct240m', 'pct1h', 'pct4h', 'pct7d', 'pct30d', 'pct1y', 'fromTop', 'pct5', 'pct20', 'pct60', 'pctYtd', 'pctY'] as const;
export type HeatColor = (typeof HEAT_COLORS)[number];
export const HEAT_PALETTES = ['classic', 'safe', 'mono'] as const;

export interface Heat {
  /** '500', 'ndx', '100', '300', '1000', 'all', 'noStable', 'noBitcoin', 'defi', an index of another country's list, or `screen`: what the screener lists */
  set: string;
  size: 'cap' | 'turnover' | 'volume' | 'diluted' | SumId;
  /** `equal`: tiles are alike, and the size decides only on their order. */
  layout: 'area' | 'equal';
  color: HeatColor;
  group: 'sector' | 'none';
  palette: (typeof HEAT_PALETTES)[number];
  /** What is written on a tile */
  title: 'code' | 'name' | 'none';
  value: 'color' | 'price' | 'size' | 'none';
  /** On tiles that are large enough */
  logo: 'show' | 'none';
  /** The change with the full colour, by what the colour tells */
  spans: Partial<Record<HeatColor, number>>;
  /** The only sector shown */
  only: SectorId | '';
}
export type HeatPart = 'set' | 'size' | 'layout' | 'color' | 'group' | 'palette' | 'title' | 'value' | 'logo';
type Parts = { readonly [P in HeatPart]: readonly Heat[P][] };

const LAYOUT = ['area', 'equal'] as const;
const TILE = { title: ['code', 'name', 'none'], value: ['color', 'price', 'size', 'none'], logo: ['show', 'none'] } as const;

type Mapped = Exclude<MarketId, TableOnly>;
const mapped = (): Mapped => (isTableOnly(market.id) ? 'coins' : market.id);
const abroad = (color: readonly HeatColor[], size: Parts['size'] = ['cap', 'turnover', 'volume']): Parts => ({ set: ['300', '100', 'all', 'screen'], size, layout: LAYOUT, color, group: ['sector', 'none'], palette: HEAT_PALETTES, ...TILE });
/** What there is to choose from; the first is what a market begins with. */
const PARTS: Record<Mapped, Parts> = {
  stocks: { set: ['500', 'ndx', '100', '300', '1000', 'all', 'screen'], size: ['cap', 'turnover', 'turnoverW', 'turnoverM', 'volume', 'volumeW', 'volumeM'], layout: LAYOUT, color: ['pct', 'pct60m', 'pct240m', 'perfW', 'perfM', 'perf3M', 'perf6M', 'perfYtd', 'perfY', 'gap', 'extPct', 'relVolume', 'volatW', 'volatM', 'fromHigh'], group: ['sector', 'none'], palette: HEAT_PALETTES, ...TILE },
  hk: abroad(['pct', 'pct5', 'pct20', 'pct60', 'pctYtd', 'perfY', 'gap', 'relVolume', 'volatW', 'volatM', 'fromHigh']),
  cn: abroad(['pct', 'pct5', 'pct20', 'pct60', 'pctYtd', 'pctY', 'gap', 'relVolume', 'volatW', 'volatM', 'fromHigh']),
  jp: abroad(['pct', 'perfW', 'perfM', 'perf3M', 'perf6M', 'perfYtd', 'perfY', 'gap', 'volatW', 'volatM', 'fromHigh'], ['cap', 'volume']),
  funds: { set: ['300', '100', '1000', 'all', 'screen'], size: ['cap', 'turnover', 'volume'], layout: LAYOUT, color: ['pct', 'pct60m', 'pct240m', 'perfW', 'perfM', 'perf3M', 'perf6M', 'perfYtd', 'perfY', 'gap', 'extPct', 'relVolume', 'volatW', 'volatM', 'fromHigh'], group: ['sector', 'none'], palette: HEAT_PALETTES, ...TILE },
  coins: { set: ['100', 'noStable', 'noBitcoin', 'defi', '300', 'all', 'screen'], size: ['cap', 'turnover', 'diluted'], layout: LAYOUT, color: ['pct', 'pct1h', 'pct4h', 'pct7d', 'pct30d', 'pct1y', 'fromTop'], group: ['none', 'sector'], palette: HEAT_PALETTES, ...TILE },
};
export function heatParts(): Parts {
  const parts = PARTS[mapped()];
  if (!isAbroad(market.id)) return parts;
  const [most, less, ...rest] = parts.set;
  return { ...parts, set: [most, less, ...market.now.indexIds, ...rest] };
}
export const HEAT_PART_IDS: readonly HeatPart[] = ['set', 'size', 'layout', 'color', 'group', 'palette', 'title', 'value', 'logo'];

/** Choices for the end of the scale; the first is the one to begin with. */
export const SPANS: Record<HeatColor, readonly number[]> = {
  pct: [3, 1, 2, 5, 10],
  perfW: [6, 3, 10, 20],
  perfM: [12, 6, 20, 40],
  perf3M: [20, 10, 40],
  perf6M: [30, 15, 60],
  perfYtd: [40, 20, 80],
  perfY: [40, 20, 80],
  volatW: [5, 3, 8],
  volatM: [5, 3, 8],
  gap: [2, 1, 3, 5],
  extPct: [2, 1, 3, 5],
  relVolume: [2, 1, 3, 5],
  fromHigh: [40, 20, 60],
  pct60m: [1, 0.5, 2, 5],
  pct240m: [2, 1, 3, 5],
  pct1h: [1, 0.5, 2, 5],
  pct4h: [2, 1, 3, 5],
  pct7d: [10, 5, 20, 40],
  pct30d: [25, 10, 50],
  pct1y: [100, 50, 200],
  fromTop: [90, 50, 70],
  pct5: [6, 3, 10, 20],
  pct20: [12, 6, 20, 40],
  pct60: [20, 10, 40],
  pctYtd: [40, 20, 80],
  pctY: [40, 20, 80],
};
/** Never below 0 */
export const isRise = (c: HeatColor): boolean => c === 'relVolume' || c === 'volatW' || c === 'volatM';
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
    // It was one of the sizes before.
    layout: o.size === 'equal' ? 'equal' : pick(p.layout, o.layout),
    color: pick(p.color, o.color),
    group: pick(p.group, o.group),
    palette: pick(p.palette, o.palette),
    title: pick(p.title, o.title),
    value: pick(p.value, o.value),
    logo: pick(p.logo, o.logo),
    spans: Object.fromEntries(HEAT_COLORS.flatMap((c) => (SPANS[c].includes(spans[c] as number) ? [[c, spans[c]]] : []))),
    only: market.now.kinds.find((s) => s === o.only) ?? '',
  };
}

export const heat = {
  get: (): Heat => readHeat(prefs.get<unknown>(keyOf('heat'), undefined)),
  set(part: Partial<Heat>): void {
    // While it is not known which indices a market has, the one that was chosen is not shown, but kept.
    const was = market.now.unlisted ? prefs.get<Partial<Heat> | null>(keyOf('heat'), null)?.set : undefined;
    prefs.set(keyOf('heat'), { ...heat.get(), ...(typeof was === 'string' ? { set: was } : {}), ...part });
  },
  on: (fn: () => void): Unsub => prefs.on(keyOf('heat'), fn),
};
export const spanOf = (h: Heat): number => h.spans[h.color] ?? SPANS[h.color][0];

/** Which rows the heatmap has, as a question to the server */
export function heatQuery({ set, size, color }: Pick<Heat, 'set' | 'size' | 'color'>): string {
  const asked = [...new Set<string>([size, color])].filter((id) => isTechnical(id) || isSum(id) || isExtended(id));
  const cols = asked.length > 0 ? `&cols=${asked.join()}` : '';
  if (set === 'screen') return queryOf({ ...screen.get(), sort: 'cap', up: false, then: [], cols: [] }, { offset: 0, limit: 2000 }) + cols;
  const index = market.now.indexIds.includes(set) || set === 'defi';
  const limit = index || set === 'all' ? 2000 : set === 'noStable' || set === 'noBitcoin' ? 100 : set;
  const more = index ? `&index=${set}` : set === 'noStable' ? '&sector=coin' : set === 'noBitcoin' ? '&f=rank:2:' : '';
  return `sort=cap&dir=desc&offset=0&classes=one&limit=${limit}${more}${cols}`;
}

/** The least size of what is in the lists of movers, in dollars or the country's own money */
const FLOORS: Record<Mapped, readonly number[]> = { stocks: [0, 2e9, 1e10, 5e10, 2e11], hk: [0, 2e10, 1e11, 5e11], cn: [0, 5e10, 1e11, 5e11], jp: [0, 1e12, 5e12, 1e13], funds: [0, 1e8, 1e9, 1e10], coins: [0, 1e8, 1e9, 1e10] };
export const floors = (): readonly number[] => FLOORS[mapped()];
/** The ends of the list of coins are of ones hardly anybody trades. */
const BEGIN: Record<Mapped, number> = { stocks: 0, hk: 0, cn: 0, jp: 0, funds: 0, coins: 1e8 };
export const floor = {
  get: (): number => floors().find((v) => v === prefs.get<unknown>(keyOf('floor'), undefined)) ?? BEGIN[mapped()],
  set: (v: number): void => prefs.set(keyOf('floor'), v),
  on: (fn: () => void): Unsub => prefs.on(keyOf('floor'), fn),
};

/** The exchange the movers are of, '' for all */
export const venue = {
  get: (): string => market.now.venues.find((v) => v === prefs.get<unknown>(keyOf('venue'), '')) ?? '',
  set: (v: string): void => prefs.set(keyOf('venue'), v),
  on: (fn: () => void): Unsub => prefs.on(keyOf('venue'), fn),
};

/** What the table below the movers sums up; only stocks have industries. */
export const groupBy = {
  get: (): 'sector' | 'industry' => ((market.now.indices || isAbroad(market.id)) && prefs.get<unknown>('markets.groupBy', '') === 'industry' ? 'industry' : 'sector'),
  set: (v: string): void => prefs.set('markets.groupBy', v),
  on: (fn: () => void): Unsub => prefs.on('markets.groupBy', fn),
};

/** What the screener is to show of a line of that table */
export const groupArg = (g: { id: string }): object => ({ ...(groupBy.get() === 'industry' ? { industry: g.id } : { sector: g.id }), tab: 'movers' });

/** Whether the conditions above the table are put away, on every device */
export const barHidden = {
  get: (): boolean => prefs.get<unknown>('markets.barHidden', false) === true,
  set: (v: boolean): void => prefs.set('markets.barHidden', v),
  on: (fn: () => void): Unsub => prefs.on('markets.barHidden', fn),
};

export const CHART_SPANS = ['1M', '3M', '6M', 'YTD', '1Y', '2Y'] as const;
export type ChartSpan = (typeof CHART_SPANS)[number];
export const CHART_SHAPES = ['line', 'area', 'bars', 'candles'] as const;
/** What is drawn beside the price; the averages are those of the columns, over days */
export const CHART_WITH = ['volume', 'sma.50', 'sma.200', 'ema.50', 'ema.200'] as const;
export type ChartWith = (typeof CHART_WITH)[number];
/** Tiles beside each other and below each other in sight at most, when that is chosen */
export const MOST_TILES = 4;
export interface Look {
  /** The result as small charts, not as a table */
  on: boolean;
  span: ChartSpan;
  shape: (typeof CHART_SHAPES)[number];
  with: ChartWith[];
  /** 0 for as many as there is room for */
  across: number;
  down: number;
}

const tiles = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MOST_TILES ? v : 0);

/** What is stored may come from another version. */
export function readLook(raw: unknown): Look {
  const o = (raw ?? {}) as Partial<Record<keyof Look, unknown>>;
  return { on: o.on === true, span: CHART_SPANS.find((x) => x === o.span) ?? '3M', shape: pick(CHART_SHAPES, o.shape), with: Array.isArray(o.with) ? CHART_WITH.filter((x) => (o.with as unknown[]).includes(x)) : ['volume', 'sma.50', 'sma.200'], across: tiles(o.across), down: tiles(o.down) };
}

/** How the screener shows its result, the same for all markets; pools have no charts. */
export const look = {
  get: (): Look => {
    const v = readLook(prefs.get<unknown>('markets.charts', undefined));
    return { ...v, on: v.on && market.id !== 'pools' };
  },
  set: (part: Partial<Look>): void => prefs.set('markets.charts', { ...readLook(prefs.get<unknown>('markets.charts', undefined)), ...part }),
  on: (fn: () => void): Unsub => prefs.on('markets.charts', fn),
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
