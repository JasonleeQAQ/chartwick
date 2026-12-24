/** The figures of the library's script "coin_figures": their ids on the server, the script's own names for them (a test holds both lists together), and what kind of number each is. */
export type CoinKind = 'money' | 'coins' | 'count' | 'hash' | 'ratio';

/** The script that draws a figure of a coin's network */
export const COINS = 'lib:coin_figures';

export const COIN_FIGURES = [
  ['fees', 'Fees', 'money'],
  ['revenue', 'Revenue', 'money'],
  ['tvl', 'Value locked', 'money'],
  ['supply', 'Supply', 'coins'],
  ['addresses', 'Addresses with a balance', 'count'],
  ['active', 'Active addresses', 'count'],
  ['transactions', 'Transactions', 'count'],
  ['hashrate', 'Hash rate', 'hash'],
  ['mvrv', 'Market value to realised value', 'ratio'],
] as const satisfies ReadonlyArray<readonly [id: string, option: string, kind: CoinKind]>;

export type CoinFigureId = (typeof COIN_FIGURES)[number][0];
export const optionOf = (id: string): string | undefined => COIN_FIGURES.find((f) => f[0] === id)?.[1];
