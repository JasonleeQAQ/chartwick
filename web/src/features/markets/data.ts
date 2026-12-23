import { request } from '../../net/api';
import { refreshes } from './refreshes';
import { queryOf, type Screen } from './model';
import { market } from './market';
import type { ListsReply, StockReply, StockRow } from './types';

/** Rows in one request */
export const PAGE = 100;

const beside = (row: StockRow): void => void Object.assign(row, row.tech, row.fund);

/** Rows of the market that is shown */
export async function askRows(query: string, signal?: AbortSignal): Promise<StockReply> {
  const r = await request<StockReply>(`/api/markets/${market.id}?${query}`, { signal });
  r.rows.forEach(beside);
  return r;
}
export const askPage = (s: Screen, offset: number, signal?: AbortSignal, limit = PAGE): Promise<StockReply> => askRows(queryOf(s, { offset, limit }), signal);

export async function askLists(query: string, signal?: AbortSignal, of = market.id): Promise<ListsReply> {
  const r = await request<ListsReply>(`/api/markets/lists?market=${of}&${query}`, { signal });
  for (const top of r.tops) top.rows.forEach(beside);
  return r;
}

const FILLING = 5_000;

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
    this.every = state === 'reading' ? FILLING : refreshes.get() * 1000;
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
