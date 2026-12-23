import type { CoinNumberId } from './coins';
import type { FundamentalId, Period } from './fundamental';
import type { PoolNumberId } from './pools';
import type { SumId } from './sums';
import type { TechnicalId } from './technical';

/** `GET /api/markets/stocks`, `funds`, `coins`, `pairs` and `pools`. A number that is not known is left out; the technical ones come in `tech`, those of the companies' reports in `fund`; both are put beside the others. */
export interface StockRow extends Partial<Record<TechnicalId | FundamentalId | CoinNumberId | PoolNumberId | SumId, number>> {
  symbol: string;
  /** Of a coin: 'BTC', whatever pair its symbol is */
  code?: string;
  /** Of a pair: what it is priced in, the end of its code */
  quote?: string;
  name: string;
  venue?: string;
  sector?: string;
  industry?: string;
  index?: string;
  price?: number;
  pct?: number;
  chg?: number;
  gap?: number;
  open?: number;
  high?: number;
  low?: number;
  range?: number;
  volume?: number;
  avgVolume?: number;
  relVolume?: number;
  turnover?: number;
  cap?: number;
  /** Nothing: borne out. `quote`: only the quote source has it. `filing`: price times the shares filed. `unsure`: the sources contradict each other, `cap` is left out. */
  capFrom?: 'quote' | 'filing' | 'unsure';
  pe?: number;
  /** What stands in for the price to `eps` */
  peFrom?: 'income' | 'quote';
  /** Why there is no `pe` */
  peWhy?: 'loss' | 'few' | 'unfiled' | 'unsure' | 'reading';
  /** Diluted earnings a share of the four quarters to `epsEnd` */
  eps?: number;
  epsEnd?: string;
  yearHigh?: number;
  yearLow?: number;
  fromHigh?: number;
  fromLow?: number;
  at?: number;
  tech?: Partial<Record<TechnicalId | SumId, number>>;
  fund?: Partial<Record<FundamentalId, number>>;
  /** The ends of the periods that are asked for */
  ends?: Partial<Record<Period, string>>;
  /** Why figures of its reports are missing: not read yet, nothing filed, too old, or amounts in another currency */
  fundWhy?: 'reading' | 'none' | 'old' | 'currency';
  /** The next ex-date that is announced */
  ex?: string;
}

export interface StockReply {
  state: 'ok' | 'reading' | 'unavailable';
  rows: StockRow[];
  total: number;
  count: number;
  /** Left out because a condition is about a number they do not have */
  unknown?: number;
  /** There when technical columns are asked for */
  technical?: {
    stocks: number;
    day?: string;
    /** The day is not over */
    live?: boolean;
    /** Stocks whose daily bars are still to be read, and when that is done */
    left?: number;
    until?: number;
    /** When a source that refused is asked again */
    next?: number;
  };
  /** There when columns of reports are asked for: how many stocks have them, and when the rest is read */
  fundamentals?: { stocks: number; left?: number; until?: number; next?: number };
  asOf: number;
  earningsAt?: number;
  next?: number;
  /** When the SEC, and the second source of share numbers, are asked again after a refusal */
  filingsNext?: number;
  countsNext?: number;
  sources: string[];
  /** Exchanges whose pairs are missing, or some of them */
  without?: string[];
}

/** A sector, an industry or a kind as a whole */
export interface GroupRow {
  id: string;
  /** That an industry is of */
  sector?: string;
  count: number;
  cap: number;
  turnover: number;
  pct?: number;
  up: number;
  down: number;
  pe?: number;
  /** Dividends of a year in percent of the market values */
  divYield?: number;
  /** Codes of the ones that moved most */
  best?: string;
  worst?: string;
}

/** `GET /api/markets/lists` */
export interface ListsReply extends Omit<StockReply, 'rows'> {
  tops: Array<{ id: string; rows: StockRow[] }>;
  breadth: { up: number; down: number; same: number; high: number; low: number };
  groups: GroupRow[];
}
