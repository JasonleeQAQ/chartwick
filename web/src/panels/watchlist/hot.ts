import type { Unsub } from '../../core/events';
import { getLang, t } from '../../core/i18n';
import { store } from '../../core/store';
import type { ListsReply, StockRow } from '../../features/markets/types';
import { request } from '../../net/api';
import type { Watchlist } from '../../net/types';
import './display-messages';
import { hotLists, isHotList, watchlists } from './service';

/** What there is to look at, by market; the names are those of the server's lists. */
const MOVES = ['gapUp', 'gapDown', 'volatile', 'nearHigh', 'nearLow'] as const;
export const HOT = {
  stocks: ['gainers', 'losers', 'active', 'unusual', 'gapUp', 'gapDown', 'volatile', 'nearHigh', 'nearLow', 'oversold', 'overbought'],
  funds: ['gainers', 'losers', 'active', 'unusual'],
  coins: ['gainers', 'losers', 'active', 'weekUp', 'weekDown', 'newest'],
  hk: ['gainers', 'losers', 'active', 'unusual', ...MOVES],
  cn: ['gainers', 'losers', 'active', 'unusual', ...MOVES],
  // Their source has no turnover.
  jp: ['gainers', 'losers', ...MOVES],
} as const;
type HotMarket = keyof typeof HOT;
export const HOT_MARKETS = Object.keys(HOT) as HotMarket[];
export const hotId = (market: HotMarket, top: string): string => `hot:${market}:${top}`;

const MINUTE = 60_000;
/** While the server reads its table */
const SOON = 5_000;
const LENGTH = 50;
/** Hardly anybody trades the coins at the ends of the table. */
const LEAST: Partial<Record<HotMarket, string>> = { coins: '&f=cap:1e8:' };

const partsOf = (id: string): [HotMarket, string] | null => {
  const [, market, top] = id.split(':');
  const m = HOT_MARKETS.find((x) => x === market);
  return m && (HOT[m] as readonly string[]).includes(top) ? [m, top] : null;
};

type Ask = (url: string) => Promise<ListsReply>;

/** Lists of the movers as watchlists that nobody can change. The one that is open is read again every minute. */
export class HotLists {
  private readonly rows = new Map<HotMarket, ListsReply['tops']>();
  /** The same object as long as nothing changed, so that it can be compared. */
  private readonly made = new Map<string, { of: StockRow[] | undefined; lang: string; list: Watchlist }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private turn = 0;
  private open = '';

  constructor(
    private readonly changed: () => void,
    private readonly ask: Ask = (url) => request<ListsReply>(url),
  ) {}

  of = (id: string): Watchlist | undefined => {
    const parts = partsOf(id);
    if (!parts) return undefined;
    const [market, top] = parts;
    const of = this.rows.get(market)?.find((x) => x.id === top)?.rows;
    const had = this.made.get(id);
    if (had && had.of === of && had.lang === getLang()) return had.list;
    const name = market === 'stocks' ? t(`watch.hot.${top}`) : `${t(`watch.hot.${market}`)}: ${t(`watch.hot.${top}`)}`;
    // A coin nobody trades here for dollars has no quotes and no chart.
    const symbols = (of ?? []).filter((r) => !r.symbol.startsWith('COIN:')).map((r) => ({ symbol: r.symbol, ...(r.code ? { display: r.code } : {}) }));
    const list = { id, name, sections: [{ name: '', symbols }] };
    this.made.set(id, { of, lang: getLang(), list });
    return list;
  };

  /** Reads the market of the list as long as it is open; '' for none. */
  follow(id: string): void {
    if (id === this.open) return;
    this.open = id;
    this.again(0);
  }

  private again(ms: number): void {
    clearTimeout(this.timer);
    this.turn++;
    if (partsOf(this.open)) this.timer = setTimeout(() => void this.load(), ms);
  }

  private async load(): Promise<void> {
    const market = partsOf(this.open)?.[0];
    if (!market) return;
    if (document.hidden) return this.again(MINUTE);
    const turn = this.turn;
    const r = await this.ask(`/api/markets/lists?market=${market}&n=${LENGTH}${LEAST[market] ?? ''}`).catch(() => null);
    if (turn !== this.turn) return;
    // What was read last stays when nothing comes.
    if (r && (r.count > 0 || !this.rows.has(market))) {
      const before = this.rows.get(market);
      this.rows.set(market, r.tops.map((top) => {
        const old = before?.find((x) => x.id === top.id);
        return old && old.rows.map((x) => x.symbol).join() === top.rows.map((x) => x.symbol).join() ? old : top;
      }));
      this.changed();
    }
    this.again(!r || r.state === 'reading' ? SOON : MINUTE);
  }
}

export function startHotLists(): Unsub {
  const lists = new HotLists(() => store.look());
  hotLists.of = lists.of;
  store.look();
  const now = (): void => {
    const id = watchlists.active()?.id ?? '';
    lists.follow(isHotList(id) ? id : '');
  };
  now();
  const off = store.subscribe((s) => watchlists.active(s)?.id, now);
  return () => {
    off();
    lists.follow('');
  };
}
