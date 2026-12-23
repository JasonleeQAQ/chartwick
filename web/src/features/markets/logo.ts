import { symbolLogo } from '../../ui/symbol-logo';
import { rowCode } from './format';
import type { StockRow } from './types';

/** Further down the list of coins, codes are also those of better known ones: these keep their letter. */
const KNOWN = 200;

/** The round picture beside the code of a row */
export function rowLogo(r: StockRow): HTMLElement {
  const logo = symbolLogo();
  // A coin's picture goes by its code as in a pair; in small letters there is none of that name. A pair has a symbol of its own.
  const coin = r.code && /^(COIN|POOL):/.test(r.symbol) && (r.rank !== undefined && r.rank <= KNOWN ? `${r.code}USDT` : r.code.toLowerCase());
  logo.set(coin || r.symbol, rowCode(r), r.name);
  return logo.el;
}
