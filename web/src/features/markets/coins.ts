/** Columns only coins have */
export const COIN_NUMBERS = {
  rank: 'place',
  pct1h: 'percent',
  pct4h: 'percent',
  pct7d: 'percent',
  pct30d: 'percent',
  pct1y: 'percent',
  diluted: 'money',
  supply: 'count',
  maxSupply: 'count',
  top: 'price',
  fromTop: 'percent',
  age: 'days',
} as const;
export type CoinNumberId = keyof typeof COIN_NUMBERS;
export const isCoinNumber = (id: string): id is CoinNumberId => id in COIN_NUMBERS;

/** What a coin is called that no exchange here trades against the dollar, and a pool: they have no chart. */
export const hasChart = (symbol: string): boolean => !/^(COIN|POOL):/.test(symbol);
