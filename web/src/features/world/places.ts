/** What the overview of the world's markets has: only what a source of the charts gives, each named in `messages.ts`. */
export const GROUPS = {
  indices: {
    americas: ['TVC:SPX', 'TVC:IXIC', 'TVC:DJI', 'CBOE:VIX', 'BMFBOVESPA:IBOV'],
    europe: ['TVC:UKX'],
    asia: ['SSE:000001', 'SZSE:399001', 'SZSE:399006', 'SSE:000300', 'SSE:000688', 'HKEX:HSI', 'HKEX:HSTECH', 'HKEX:HSCEI', 'TVC:NI225', 'NSE:NIFTY', 'NSE:BANKNIFTY', 'BSE:SENSEX'],
  },
  futures: {
    shares: ['CME:ES', 'CME:NQ', 'CME:YM', 'CME:RTY'],
    raw: ['CME:CL', 'CME:GC', 'CME:SI'],
    china: ['INE:sc', 'SHFE:au', 'SHFE:ag', 'SHFE:cu', 'SHFE:al', 'SHFE:rb', 'DCE:i', 'DCE:m'],
  },
  currencies: {
    dollar: ['TVC:DXY', 'FX:EURUSD', 'FX:GBPUSD', 'FX:USDJPY', 'FX:USDCHF', 'FX:AUDUSD', 'FX:USDCAD', 'FX:NZDUSD'],
    china: ['FX:USDCNY', 'FX:USDCNH', 'FX:USDHKD'],
    crosses: ['FX:EURGBP', 'FX:EURJPY', 'FX:EURCHF', 'FX:EURAUD', 'FX:GBPJPY', 'FX:AUDJPY', 'FX:CADJPY', 'FX:CHFJPY'],
  },
} as const satisfies Record<string, Record<string, readonly string[]>>;
export type GroupId = keyof typeof GROUPS;
export const GROUP_IDS = Object.keys(GROUPS) as GroupId[];
export interface Region {
  id: string;
  symbols: readonly string[];
}
export const regionsOf = (g: GroupId): Region[] => Object.entries(GROUPS[g]).map(([id, symbols]) => ({ id, symbols }));
export const symbolsOf = (g: GroupId): string[] => regionsOf(g).flatMap((r) => r.symbols);

/** The small charts of the start page, the most looked at first */
export const TILES = ['TVC:SPX', 'TVC:IXIC', 'TVC:DJI', 'CBOE:VIX', 'SSE:000001', 'HKEX:HSI', 'TVC:NI225', 'TVC:UKX', 'TVC:DXY', 'FX:USDCNH', 'CME:GC', 'CME:CL'] as const;
/** What its headlines are about: shares, the dollar, coins */
export const NEWS = ['TVC:SPX', 'TVC:DXY', 'BITSTAMP:BTCUSD'] as const;
