import { TECHNICAL_IDS, TECHNICAL_SETS } from './technical';
import { EMPTY, PRESETS, SECTORS, type ColumnId, type Market, type NumberId, type Preset, type PresetId } from './model';
import { offers } from './offers';
import type { AbroadId } from './tabs';

const some = (ids: ReadonlyArray<keyof typeof PRESETS>): Partial<Record<PresetId, Preset>> => Object.fromEntries(ids.map((id) => [id, PRESETS[id]]));
/** What every source has */
const NUMBERS: readonly NumberId[] = ['price', 'pct', 'chg', 'gap', 'open', 'high', 'low', 'range', 'volume', 'cap', 'yearHigh', 'yearLow', 'fromHigh', 'fromLow'];
const TRADED: readonly NumberId[] = ['relVolume', 'turnover', 'pe', 'yield', 'pct5', 'pct10', 'pct20', 'pct60', 'pctYtd'];

/** Of the largest of each market, whose daily bars the server keeps. There is no index to say a beta against. */
const TECHNICAL: readonly NumberId[] = TECHNICAL_IDS.filter((id) => id !== 'beta');

/** `numbers`: beside those of every source; `venues`: exchanges to choose from */
function abroad(id: AbroadId, numbers: readonly NumberId[], venues: readonly string[] = []): Market {
  const all = [...NUMBERS, ...numbers, ...TECHNICAL];
  // A list need not say of what sector and industry its shares are.
  const offer = offers.get(id);
  const words: ColumnId[] = offer ? [...(offer.sectors ? ['sector' as const] : []), ...(offer.industries.length > 0 ? ['industry' as const] : [])] : ['sector', 'industry'];
  const has = (cols: readonly ColumnId[]): ColumnId[] => cols.filter((c) => words.includes(c) || all.includes(c as NumberId));
  const overview = has(['price', 'pct', 'volume', 'relVolume', 'cap', 'pe', 'yield', 'sector', 'industry']);
  const rich = numbers.length > 0;
  return {
    numbers: all,
    columns: [...all, ...words],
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
    kinds: words.includes('sector') ? SECTORS : [],
    venues,
    indices: false,
    indexIds: offer?.indices.map((i) => i.id) ?? [],
    daily: true,
    countries: [],
    quotes: offer?.industries ?? [],
    unlisted: !offer,
    empty: { ...EMPTY, cols: overview },
  };
}

/** As the lists are now */
export const abroadMarkets = (): Record<AbroadId, Market> => ({
  hk: abroad('hk', TRADED),
  cn: abroad('cn', [...TRADED, 'pctY'], ['SSE', 'SZSE']),
  jp: abroad('jp', []),
});
