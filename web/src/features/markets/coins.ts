/** Columns only coins have */
export const COIN_NUMBERS = {
  rank: 'place',
  pct1h: 'percent',
  pct7d: 'percent',
  pct30d: 'percent',
  pct1y: 'percent',
  diluted: 'money',
  supply: 'count',
  maxSupply: 'count',
  top: 'price',
  fromTop: 'percent',
} as const;
export type CoinNumberId = keyof typeof COIN_NUMBERS;
export const isCoinNumber = (id: string): id is CoinNumberId => id in COIN_NUMBERS;

/** What a coin is called that no exchange here trades against the dollar: it has no chart. */
const NO_CHART = 'COIN:';
export const hasChart = (symbol: string): boolean => !symbol.startsWith(NO_CHART);
