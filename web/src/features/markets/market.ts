import { t } from '../../core/i18n';
import { COIN_NUMBERS, type CoinNumberId } from './coins';
import { EMPTY, PRESETS, STOCKS, type ColumnId, type Market, type NumberId, type Preset, type PresetId } from './model';
import type { MarketId } from './tabs';

export type { MarketId };
export const MARKET_IDS: readonly MarketId[] = ['stocks', 'funds', 'coins'];

const some = (ids: ReadonlyArray<keyof typeof PRESETS>): Partial<Record<PresetId, Preset>> => Object.fromEntries(ids.map((id) => [id, PRESETS[id]]));

const FUND_NUMBERS: readonly NumberId[] = ['price', 'pct', 'chg', 'gap', 'open', 'high', 'low', 'range', 'volume', 'avgVolume', 'relVolume', 'turnover', 'cap', 'yearHigh', 'yearLow', 'fromHigh', 'fromLow'];
const FUND_OVERVIEW: readonly ColumnId[] = ['price', 'pct', 'volume', 'relVolume', 'turnover', 'cap', 'sector'];
const FUNDS: Market = {
  numbers: FUND_NUMBERS,
  columns: [...FUND_NUMBERS, 'sector'],
  sets: { overview: FUND_OVERVIEW, day: STOCKS.sets.day, volume: STOCKS.sets.volume, year: STOCKS.sets.year },
  presets: some(['largest', 'gainers', 'losers', 'active', 'unusual', 'gapUp', 'gapDown', 'volatile', 'nearHigh', 'nearLow']),
  kinds: ['equity', 'bonds', 'commodities', 'coins', 'options', 'leveraged'],
  indices: false,
  empty: { ...EMPTY, cols: [...FUND_OVERVIEW] },
};

const COIN_COLUMNS: readonly NumberId[] = ['price', 'pct', 'high', 'low', 'range', 'turnover', 'cap', ...(Object.keys(COIN_NUMBERS) as CoinNumberId[])];
const COIN_OVERVIEW: readonly ColumnId[] = ['rank', 'price', 'pct', 'pct7d', 'turnover', 'cap', 'fromTop', 'sector'];
const COINS: Market = {
  numbers: COIN_COLUMNS,
  columns: [...COIN_COLUMNS, 'sector'],
  sets: {
    overview: COIN_OVERVIEW,
    performance: ['price', 'pct1h', 'pct', 'pct7d', 'pct30d', 'pct1y', 'fromTop'],
    supply: ['price', 'cap', 'diluted', 'supply', 'maxSupply', 'turnover'],
    day: ['price', 'pct', 'high', 'low', 'range', 'turnover'],
  },
  presets: {
    ...some(['largest', 'gainers', 'losers', 'volatile']),
    active: { ...PRESETS.active, cols: 'overview' },
    weekUp: { where: [{ col: 'pct7d', from: 0 }], sort: 'pct7d', up: false, cols: 'performance' },
    weekDown: { where: [{ col: 'pct7d', to: 0 }], sort: 'pct7d', up: true, cols: 'performance' },
    nearTop: { where: [{ col: 'fromTop', from: -10 }], sort: 'fromTop', up: false, cols: 'performance' },
  },
  kinds: ['coin', 'stable'],
  indices: false,
  empty: { ...EMPTY, cols: [...COIN_OVERVIEW] },
};

export const MARKETS: Record<MarketId, Market> = { stocks: STOCKS, funds: FUNDS, coins: COINS };

const KEY = 'chartwick.markets.market';
const stored = (): MarketId => {
  try {
    return MARKET_IDS.find((m) => m === localStorage.getItem(KEY)) ?? 'stocks';
  } catch {
    return 'stocks';
  }
};
let current = stored();

/** The market the pages show, on this device */
export const market = {
  get id(): MarketId {
    return current;
  },
  get now(): Market {
    return MARKETS[current];
  },
  set(id: MarketId): void {
    if (id === current) return;
    current = id;
    try {
      localStorage.setItem(KEY, id);
    } catch {
      // Without storage the next visit begins with the stocks.
    }
  },
};

/** A text that may have its own words for the market that is shown: `key@coins` */
export function mt(key: string, vars?: Record<string, string | number>): string {
  const own = `${key}@${current}`;
  const text = t(own, vars);
  return text === own ? t(key, vars) : text;
}
export const colName = (id: string): string => mt(`mkt.col.${id}`);
