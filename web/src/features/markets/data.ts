import { request } from '../../net/api';
import { extendedOf } from './extended';
import { refreshes } from './refreshes';
import { queryOf, type Screen } from './model';
import { getLang } from '../../core/i18n';
import { market } from './market';
import { isAbroad } from './tabs';
import type { ListsReply, StockReply, StockRow } from './types';

/** Rows in one request */
export const PAGE = 100;

const beside = (row: StockRow): void => void Object.assign(row, row.tech, row.fund, extendedOf(row), row.nameZh && getLang() === 'zh' && { name: row.nameZh });

/** Rows of the market that is shown */
export async function askRows(query: string, signal?: AbortSignal): Promise<StockReply> {
  const r = await request<StockReply>(`/api/markets/${isAbroad(market.id) ? `stocks?market=${market.id}&` : `${market.id}?`}${query}`, { signal });
  r.rows.forEach(beside);
  return r;
}
export const askPage = (s: Screen, offset: number, signal?: AbortSignal, limit = PAGE): Promise<StockReply> => askRows(queryOf(s, { offset, limit }), signal);

export async function askLists(query: string, signal?: AbortSignal, of = market.id): Promise<ListsReply> {
  const r = await request<ListsReply>(`/api/markets/lists?market=${of}&${query}`, { signal });
  for (const top of r.tops) top.rows.forEach(beside);
  // Not every country's source has what each list is of.
  if (isAbroad(of)) r.tops = r.tops.filter((top) => top.rows.length > 0 || r.count === 0);
  return r;
}

const FILLING = 5_000;
/** After a question that failed */
const AGAIN = 30_000;

/** Asks again while the page is looked at; sooner while the server still fills its table. */
export class Poll {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private at = Date.now();
  private every = refreshes.get() * 1000;
  private readonly seen = (): void => {
    if (!document.hidden && this.every > 0 && Date.now() - this.at >= this.every) this.fire();
  };

  constructor(private readonly ask: () => void) {
    document.addEventListener('visibilitychange', this.seen);
  }

  /** An answer came. */
  answered(state: StockReply['state']): void {
    this.next(state === 'reading' ? FILLING : refreshes.get() * 1000);
  }

  /** None came. Who has it asked only by hand does so now too. */
  failed(): void {
    this.next(Math.min(AGAIN, refreshes.get() * 1000));
  }

  private next(every: number): void {
    this.every = every;
    this.at = Date.now();
    if (this.timer) clearTimeout(this.timer);
    this.timer = this.every === 0 ? null : setTimeout(() => this.seen(), this.every + 20);
  }

  private fire(): void {
    this.at = Date.now();
    if (this.timer) clearTimeout(this.timer);
    this.timer = this.every === 0 ? null : setTimeout(() => this.seen(), this.every + 20);
    this.ask();
  }

  destroy(): void {
    if (this.timer) clearTimeout(this.timer);
    document.removeEventListener('visibilitychange', this.seen);
  }
}
