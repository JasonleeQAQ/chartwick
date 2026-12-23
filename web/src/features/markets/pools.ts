/** Columns only pools of decentralised exchanges have; all but the first are of 24 hours, the last of 6. */
export const POOL_NUMBERS = {
  liquidity: 'money',
  trades: 'count',
  buys: 'count',
  sells: 'count',
  buyers: 'count',
  sellers: 'count',
  pct6h: 'percent',
} as const;
export type PoolNumberId = keyof typeof POOL_NUMBERS;
export const isPoolNumber = (id: string): id is PoolNumberId => id in POOL_NUMBERS;

/** Its network and address, of 'POOL:eth:0x88e6…' */
export function poolOf(symbol: string): { network: string; address: string } | undefined {
  const m = /^POOL:([^:]+):(.+)$/.exec(symbol);
  return m ? { network: m[1], address: m[2] } : undefined;
}

/** Where the source shows it */
export function poolPage(symbol: string): string | undefined {
  const p = poolOf(symbol);
  return p && `https://www.geckoterminal.com/${encodeURIComponent(p.network)}/pools/${encodeURIComponent(p.address)}`;
}
