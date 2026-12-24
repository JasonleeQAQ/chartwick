/** What is shown where a market has no bars of seconds */
export const SHORTEST = '1m';

export const isSeconds = (tf: string): boolean => tf.endsWith('s');

/** Until the server has told: only spot pairs of Binance, whose names have no exchange in front, and futures in China have them. */
export const likelySeconds = (symbol: string): boolean =>
  !/\.P\b/.test(symbol) && Array.from(symbol.matchAll(/([A-Za-z_]+):/g)).every((m) => /^(SHFE|INE|DCE|CZCE|CFFEX|GFEX)$/.test(m[1]));

/**
 * The interval a chart takes when it is asked for `wanted`, which it may remember from before: `kept` are the seconds
 * it goes back to at the next symbol that has them.
 */
export const fitting = (wanted: string, has: boolean): { tf: string; kept?: string } => (isSeconds(wanted) && !has ? { tf: SHORTEST, kept: wanted } : { tf: wanted });
