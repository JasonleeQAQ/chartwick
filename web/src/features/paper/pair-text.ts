import { orderText } from './format';
import type { OrderRequest, PaperAccount } from './types';

/** 'Buy stop 10 AAPL @ 105.00 / Sell stop 10 @ 95.00' for two orders of which one cancels the other */
export const pairText = (a: PaperAccount | null, r: OrderRequest): string => (r.oco ? `${orderText(a, r)} / ${orderText(a, { ...r.oco, symbol: r.symbol }, false)}` : orderText(a, r));
