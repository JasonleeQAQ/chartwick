import { TECHNICAL_IDS, TECHNICAL_SETS } from './technical';
import { EMPTY, PRESETS, SECTORS, type ColumnId, type Market, type NumberId, type Preset, type PresetId } from './model';
import type { AbroadId } from './tabs';

/** The names of the industries differ from country to country, as those who sort the stocks do. The page does not offer these markets: see docs/DATA-SOURCES.md. */
const INDUSTRIES: Record<AbroadId, readonly string[]> = {
  hk: ['Agricultural Products & Services', 'Automobiles', 'Banks', 'Coal', 'Construction & Engineering', 'Consumer Staples Retail', 'Food & Beverages', 'Gold & Precious Metals', 'Health Care Equipment & Services', 'Household Appliances & Goods', 'Industrial Conglomerates', 'Industrial Engineering', 'Industrial Support', 'Insurance', 'Media & Entertainment', 'Metals & Mining', 'Oil & Gas', 'Other Financials', 'Pharmaceuticals & Biotechnology', 'Raw Materials', 'Real Estate', 'Semiconductors', 'Software & Services', 'Specialty Retail', 'Support Services', 'Technology Hardware', 'Telecommunications', 'Textiles & Apparel', 'Transportation', 'Travel & Leisure', 'Utilities'],
  cn: ['Aerospace & Defense', 'Agriculture', 'Automobiles', 'Banks', 'Basic Chemicals', 'Beauty & Personal Care', 'Brokers, Insurance & Other Financials', 'Coal', 'Communications Equipment & Services', 'Computers & Software', 'Construction & Engineering', 'Construction Materials', 'Consumer Services', 'Electrical Equipment & Batteries', 'Electronics', 'Environmental Services', 'Food & Beverages', 'Home Appliances', 'Industrial Conglomerates', 'Light Manufacturing', 'Machinery', 'Media & Entertainment', 'Nonferrous Metals', 'Oil & Gas', 'Pharmaceuticals & Health Care', 'Real Estate', 'Retail & Trade', 'Steel', 'Textiles & Apparel', 'Transportation', 'Utilities'],
  jp: ['Air Transportation', 'Banks', 'Chemicals', 'Construction', 'Electric Appliances', 'Electric Power and Gas', 'Fishery, Agriculture and Forestry', 'Foods', 'Glass and Ceramics Products', 'Information & Communication', 'Insurance', 'Iron and Steel', 'Land Transportation', 'Machinery', 'Marine Transportation', 'Metal Products', 'Mining', 'Nonferrous Metals', 'Oil and Coal Products', 'Other Financing Business', 'Other Products', 'Pharmaceutical', 'Precision Instruments', 'Pulp and Paper', 'Real Estate', 'Retail Trade', 'Rubber Products', 'Securities and Commodities Futures', 'Services', 'Textiles and Apparels', 'Transportation Equipment', 'Warehousing and Harbor Transportation Service', 'Wholesale Trade'],
};

const some = (ids: ReadonlyArray<keyof typeof PRESETS>): Partial<Record<PresetId, Preset>> => Object.fromEntries(ids.map((id) => [id, PRESETS[id]]));
/** What every source has */
const NUMBERS: readonly NumberId[] = ['price', 'pct', 'chg', 'gap', 'open', 'high', 'low', 'range', 'volume', 'cap', 'yearHigh', 'yearLow', 'fromHigh', 'fromLow'];
const TRADED: readonly NumberId[] = ['relVolume', 'turnover', 'pe', 'yield', 'pct5', 'pct10', 'pct20', 'pct60', 'pctYtd'];

/** Of the largest of each market, whose daily bars the server keeps. There is no index to say a beta against. */
const TECHNICAL: readonly NumberId[] = TECHNICAL_IDS.filter((id) => id !== 'beta');

/** `numbers`: beside those of every source; `venues`: exchanges to choose from */
function abroad(id: AbroadId, numbers: readonly NumberId[], venues: readonly string[] = []): Market {
  const all = [...NUMBERS, ...numbers, ...TECHNICAL];
  const has = (cols: readonly ColumnId[]): ColumnId[] => cols.filter((c) => c === 'sector' || c === 'industry' || all.includes(c as NumberId));
  const overview = has(['price', 'pct', 'volume', 'relVolume', 'cap', 'pe', 'yield', 'sector', 'industry']);
  const rich = numbers.length > 0;
  return {
    numbers: all,
    columns: [...all, 'sector', 'industry'],
    sets: {
      overview,
      day: ['price', 'pct', 'chg', 'gap', 'open', 'high', 'low', 'range'],
      volume: has(['price', 'pct', 'volume', 'relVolume', 'turnover', 'cap']),
      year: ['price', 'pct', 'yearHigh', 'fromHigh', 'yearLow', 'fromLow', 'cap'],
      performance: rich ? has(['price', 'pct', 'pct5', 'pct10', 'pct20', 'pct60', 'pctYtd', 'pctY']) : TECHNICAL_SETS.performance,
      technical: TECHNICAL_SETS.technical,
      trend: TECHNICAL_SETS.trend,
    },
    presets: {
      ...some(['largest', 'gainers', 'losers', 'gapUp', 'gapDown', 'volatile', 'nearHigh', 'nearLow', 'strongBuy', 'oversold', 'overbought', 'uptrend', 'newHighs', 'quiet']),
      ...(rich
        ? {
            ...some(['active', 'unusual', 'cheap']),
            monthUp: { where: [{ col: 'pct20', from: 0 }], sort: 'pct20', up: false, cols: 'performance' },
            monthDown: { where: [{ col: 'pct20', to: 0 }], sort: 'pct20', up: true, cols: 'performance' },
            yields: { where: [{ col: 'yield', from: 4 }], sort: 'yield', up: false, cols: 'overview' },
          }
        : {}),
    },
    kinds: SECTORS,
    venues,
    indices: false,
    indexIds: id === 'jp' ? ['topix100'] : [],
    daily: true,
    countries: [],
    quotes: INDUSTRIES[id],
    empty: { ...EMPTY, cols: overview },
  };
}

export const ABROAD_MARKETS: Record<AbroadId, Market> = {
  hk: abroad('hk', TRADED),
  cn: abroad('cn', [...TRADED, 'pctY'], ['SSE', 'SZSE']),
  jp: abroad('jp', []),
};
