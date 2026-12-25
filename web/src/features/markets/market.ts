import { Emitter, type Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { COIN_NUMBERS, type CoinNumberId } from './coins';
import { POOL_NUMBERS, type PoolNumberId } from './pools';
import { abroadMarkets } from './abroad-markets';
import { offers } from './offers';
import { EMPTY, PRESETS, STOCKS, type ColumnId, type Market, type NumberId, type Preset, type PresetId } from './model';
import { isFundamental } from './fundamental';
import { isParam, paramName } from './params';
import { fundamentalName } from './fundamental-view';
import { TECHNICAL_IDS } from './technical';
import { isAbroad, type MarketId } from './tabs';

export type { MarketId };
/** Those the page offers: of other countries the ones that the server has a list of */
export const marketIds = (): readonly MarketId[] => ['stocks', ...offers.ids(), 'funds', 'coins', 'pairs', 'pools'];

const some = (ids: ReadonlyArray<keyof typeof PRESETS>): Partial<Record<PresetId, Preset>> => Object.fromEntries(ids.map((id) => [id, PRESETS[id]]));

const FUND_NUMBERS: readonly NumberId[] = ['price', 'pct', 'chg', 'pct60m', 'pct240m', 'gap', 'open', 'high', 'low', 'range', 'volume', 'avgVolume', 'relVolume', 'turnover', 'cap', 'yearHigh', 'yearLow', 'fromHigh', 'fromLow', 'extPrice', 'extChg', 'extPct', 'extVolume', ...TECHNICAL_IDS.filter((id) => id !== 'beta')];
const FUND_OVERVIEW: readonly ColumnId[] = ['price', 'pct', 'volume', 'relVolume', 'turnover', 'cap', 'sector'];
const FUNDS: Market = {
  numbers: FUND_NUMBERS,
  columns: [...FUND_NUMBERS, 'sector'],
  sets: { overview: FUND_OVERVIEW, day: STOCKS.sets.day, volume: STOCKS.sets.volume, year: STOCKS.sets.year, extended: STOCKS.sets.extended, technical: STOCKS.sets.technical, trend: STOCKS.sets.trend, performance: STOCKS.sets.performance },
  presets: some(['largest', 'gainers', 'losers', 'active', 'unusual', 'gapUp', 'gapDown', 'volatile', 'nearHigh', 'nearLow', 'oversold', 'overbought', 'extGainers', 'extLosers', 'extActive']),
  kinds: ['equity', 'bonds', 'commodities', 'coins', 'options', 'leveraged'],
  venues: ['ARCA', 'NASDAQ', 'CBOE', 'NYSE'],
  indices: false,
  indexIds: [],
  daily: true,
  countries: [],
  quotes: [],
  empty: { ...EMPTY, cols: [...FUND_OVERVIEW] },
};

const COIN_COLUMNS: readonly NumberId[] = ['price', 'pct', 'high', 'low', 'range', 'turnover', 'cap', ...(Object.keys(COIN_NUMBERS) as CoinNumberId[])];
const COIN_OVERVIEW: readonly ColumnId[] = ['rank', 'price', 'pct', 'pct7d', 'turnover', 'cap', 'fromTop', 'sector'];
const COINS: Market = {
  numbers: COIN_COLUMNS,
  columns: [...COIN_COLUMNS, 'sector'],
  sets: {
    overview: COIN_OVERVIEW,
    performance: ['price', 'pct1h', 'pct4h', 'pct', 'pct7d', 'pct30d', 'pct1y', 'fromTop', 'age'],
    supply: ['price', 'cap', 'diluted', 'supply', 'maxSupply', 'turnover'],
    day: ['price', 'pct', 'high', 'low', 'range', 'turnover'],
  },
  presets: {
    ...some(['largest', 'gainers', 'losers', 'volatile']),
    active: { ...PRESETS.active, cols: 'overview' },
    weekUp: { where: [{ col: 'pct7d', from: 0 }], sort: 'pct7d', up: false, cols: 'performance' },
    weekDown: { where: [{ col: 'pct7d', to: 0 }], sort: 'pct7d', up: true, cols: 'performance' },
    newest: { where: [{ col: 'age', to: 90 }], sort: 'age', up: true, cols: 'performance' },
    nearTop: { where: [{ col: 'fromTop', from: -10 }], sort: 'fromTop', up: false, cols: 'performance' },
  },
  kinds: ['coin', 'stable'],
  venues: [],
  indices: false,
  indexIds: [],
  daily: false,
  countries: [],
  quotes: [],
  empty: { ...EMPTY, cols: [...COIN_OVERVIEW] },
};

const PAIR_NUMBERS: readonly NumberId[] = ['price', 'pct', 'high', 'low', 'range', 'turnover'];
const PAIR_OVERVIEW: readonly ColumnId[] = ['price', 'pct', 'range', 'turnover', 'sector', 'industry'];
/** The ends of these lists are of pairs hardly anybody trades. */
const traded = (id: 'gainers' | 'losers' | 'volatile'): Preset => ({ ...PRESETS[id], where: [...PRESETS[id].where, { col: 'turnover', from: 1e6 }], cols: 'overview' });
const PAIRS: Market = {
  numbers: PAIR_NUMBERS,
  columns: [...PAIR_NUMBERS, 'sector', 'industry'],
  sets: { overview: PAIR_OVERVIEW, day: ['price', 'pct', 'high', 'low', 'range', 'turnover'] },
  presets: { active: { ...PRESETS.active, cols: 'overview' }, gainers: traded('gainers'), losers: traded('losers'), volatile: traded('volatile') },
  kinds: ['spot', 'perp'],
  venues: ['Binance', 'Bybit', 'MEXC', 'Bitget', 'Hyperliquid', 'Bitstamp'],
  indices: false,
  indexIds: [],
  daily: false,
  countries: [],
  quotes: ['USDT', 'USDC', 'USD', 'FDUSD', 'USD1', 'USDE', 'TUSD', 'BUSD', 'U', 'RLUSD', 'USDS', 'USDG', 'USDF', 'BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'EUR', 'EURC', 'EURI', 'EURCV', 'GBP', 'TRY', 'BRL', 'JPY', 'AUD', 'MXN', 'PLN', 'RON', 'CZK', 'ARS', 'ZAR', 'UAH', 'IDR', 'COP', 'THB', 'AED', 'KZT', 'VND'],
  empty: { ...EMPTY, sort: 'turnover', cols: [...PAIR_OVERVIEW] },
};

const POOL_COLUMNS: readonly NumberId[] = ['price', 'pct1h', 'pct6h', 'pct', 'turnover', ...(Object.keys(POOL_NUMBERS) as PoolNumberId[]).filter((id) => id !== 'pct6h'), 'cap', 'diluted', 'age'];
const POOL_OVERVIEW: readonly ColumnId[] = ['price', 'pct', 'turnover', 'liquidity', 'trades', 'diluted', 'age', 'sector'];
/** Pools with next to nothing in them have any volume and any change. */
const liquid = (p: Preset): Preset => ({ ...p, where: [...p.where, { col: 'liquidity', from: 5e4 }] });
const POOLS: Market = {
  numbers: POOL_COLUMNS,
  columns: [...POOL_COLUMNS, 'sector'],
  sets: { overview: POOL_OVERVIEW, performance: ['price', 'pct1h', 'pct6h', 'pct', 'liquidity', 'age'], volume: ['turnover', 'liquidity', 'trades', 'buys', 'sells', 'buyers', 'sellers'] },
  presets: {
    largest: { where: [], sort: 'liquidity', up: false, cols: 'overview' },
    active: liquid({ ...PRESETS.active, cols: 'overview' }),
    busiest: liquid({ where: [], sort: 'trades', up: false, cols: 'volume' }),
    gainers: liquid({ ...PRESETS.gainers, cols: 'performance' }),
    losers: liquid({ ...PRESETS.losers, cols: 'performance' }),
    newest: liquid({ where: [{ col: 'age', to: 30 }], sort: 'age', up: true, cols: 'overview' }),
  },
  kinds: ['eth', 'solana', 'bsc', 'base', 'arbitrum', 'polygon_pos', 'sui-network', 'ton', 'other'],
  venues: [],
  indices: false,
  indexIds: [],
  daily: false,
  countries: [],
  quotes: [],
  empty: { ...EMPTY, sort: 'turnover', cols: [...POOL_OVERVIEW] },
};

export const MARKETS: Record<MarketId, Market> = { stocks: STOCKS, ...abroadMarkets(), funds: FUNDS, coins: COINS, pairs: PAIRS, pools: POOLS };
offers.on(() => Object.assign(MARKETS, abroadMarkets()));

const KEY = 'chartwick.markets.market';
const stored = (): MarketId => {
  try {
    return marketIds().find((m) => m === localStorage.getItem(KEY)) ?? 'stocks';
  } catch {
    return 'stocks';
  }
};
/** Read when it is first asked for: then it is known what is offered. */
let current: MarketId | null = null;

const events = new Emitter<{ changed: void }>();
/** The market the pages show, on this device */
export const market = {
  get id(): MarketId {
    return (current ??= stored());
  },
  get now(): Market {
    return MARKETS[market.id];
  },
  on: (fn: () => void): Unsub => events.on('changed', fn),
  set(id: MarketId): void {
    if (id === market.id) return;
    current = id;
    try {
      localStorage.setItem(KEY, id);
    } catch {
      // Without storage the next visit begins with the stocks.
    }
    events.emit('changed', undefined);
  },
};

/** A text that may have its own words for the market that is shown: `key@coins`, and `key@abroad` for the stocks of every other country */
export function mt(key: string, vars?: Record<string, string | number>): string {
  const now = market.id;
  if (isAbroad(now)) {
    const of = `${key}@abroad`;
    const all = { ...vars, place: t(`mkt.place.${now}`), money: t(`mkt.sign.${now}`) };
    const said = t(of, all);
    return said === of ? t(key, vars) : said;
  }
  const own = `${key}@${now}`;
  const text = t(own, vars);
  return text === own ? t(key, vars) : text;
}
export const colName = (id: string): string => (isParam(id) ? paramName(id) : isFundamental(id) ? fundamentalName(id) : mt(`mkt.col.${id}`));
