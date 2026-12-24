import type { ChartController } from '../../chart/controller';
import { charts } from '../../chart/host';
import { Emitter, type Unsub } from '../../core/events';
import { perFrame } from '../../core/scheduler';
import { prefs } from '../../core/store';
import { request } from '../../net/api';
import { quotes, socket } from '../../net/market';
import type { WSPaperMsg } from '../../net/types';
import { replay } from '../replay/service';
import { pnl } from './math';
import type { About, AccountInput, Backup, Feed, History, Level, OrderChange, OrderRequest, PaperAccount, PaperEvent, PaperOrder, Position, Reply } from './types';

export interface PaperEvents {
  /** Accounts, positions or orders changed; or another account is in use */
  changed: void;
  /** Prices of open positions moved (once a frame) */
  prices: void;
  happened: { account: PaperAccount; event: PaperEvent };
}

const enc = encodeURIComponent;
const url = (id: string, rest = ''): string => `/api/paper/accounts/${enc(id)}${rest}`;
const send = <T>(method: string, to: string, body?: unknown): Promise<T> => request<T>(to, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const newId = (): string => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** The paper accounts as this tab knows them. Everything is done by the server. */
class PaperService {
  readonly events = new Emitter<PaperEvents>();
  currencies: string[] = ['USD'];
  loaded = false;
  private accounts = new Map<string, PaperAccount>();
  private readonly told = new Set<string>();
  private histories = new Map<string, { key: string; data: Promise<History> }>();
  private watched: { key: string; off: Unsub } | null = null;
  /** What a replay account must know before it acts; set by the replay trading. */
  feed: ((c: ChartController) => Promise<Feed | undefined>) | null = null;

  list = (): PaperAccount[] => [...this.accounts.values()].filter((a) => a.kind === 'paper');
  get = (id: string): PaperAccount | undefined => this.accounts.get(id);

  /** The account orders on live prices go to. */
  get current(): PaperAccount | null {
    return this.accounts.get(prefs.get('paperAccount', '')) ?? this.list()[0] ?? null;
  }
  /** Those of the last replays, the newest first. */
  replays = (): PaperAccount[] => [...this.accounts.values()].filter((a) => a.kind === 'replay').sort((a, b) => b.resetAt - a.resetAt);
  /** That of the replay in this tab: another tab or device has its own. */
  get replayAccount(): PaperAccount | null {
    return this.accounts.get(replay.account ?? '') ?? null;
  }

  /** The account a chart trades with: a replay has one of its own. */
  forChart = (c: ChartController | null | undefined): PaperAccount | null => (replay.has(c) ? this.replayAccount : this.current);
  /** The one the panel shows. */
  shown = (): PaperAccount | null => this.forChart(charts.active());

  /** The chart in the replay whose bars fill orders of a symbol. */
  replayChart = (symbol: string): ChartController | undefined => charts.all().find((c) => replay.has(c) && c.symbol === symbol);

  select(id: string): void {
    prefs.set('paperAccount', id);
    this.update();
  }

  start(): () => void {
    const load = (): void => void this.load().catch(() => undefined);
    load();
    const prices = perFrame(() => this.events.emit('prices', undefined));
    const off = [
      socket.events.on('paper', (m) => this.receive(m)),
      socket.events.on('resumed', load),
      prefs.on('paperAccount', () => this.update()),
      replay.events.on('changed', () => this.update()),
      replay.events.on('time', prices),
      this.events.on('changed', () => this.watch(prices)),
      () => this.watched?.off(),
      () => prices.cancel(),
    ];
    return () => off.forEach((f) => f());
  }

  async load(): Promise<void> {
    const r = await request<{ accounts: PaperAccount[]; currencies: string[] }>('/api/paper/accounts');
    this.accounts = new Map(r.accounts.map((a) => [a.id, a]));
    this.currencies = r.currencies;
    this.loaded = true;
    this.update();
  }

  private update(): void {
    this.events.emit('changed', undefined);
  }

  private watch(fn: () => void): void {
    const symbols = this.list().flatMap((a) => (a === this.current ? Object.keys(a.positions) : []));
    const key = symbols.sort().join();
    if (key === this.watched?.key) return;
    this.watched?.off();
    this.watched = { key, off: quotes.subscribe(symbols, fn) };
  }

  /** Replies and messages may cross: an older state never replaces a newer one. */
  private take(a: PaperAccount): void {
    const old = this.accounts.get(a.id);
    if (old && old.rev > a.rev) return;
    this.accounts.set(a.id, a);
    this.update();
  }

  private receive(m: WSPaperMsg): void {
    if (!m.account) {
      if (this.accounts.delete(m.id)) this.update();
      return;
    }
    this.take(m.account);
    this.tell(m.account, m.events);
  }

  /** The reply and the message of one change both say what happened; it is told once. */
  private tell(account: PaperAccount, events: PaperEvent[] | undefined): void {
    for (const event of events ?? []) {
      const { kind, order, fill, payout } = event;
      if (kind !== 'modified' && kind !== 'protected') {
        const key = `${account.id}:${kind}:${order?.id ?? ''}:${fill?.id ?? ''}${payout ? `:${payout.symbol}:${payout.ex}` : ''}`;
        if (this.told.has(key)) continue;
        this.told.add(key);
        if (this.told.size > 500) this.told.delete(this.told.values().next().value as string);
      }
      this.events.emit('happened', { account, event });
    }
  }

  private async change(p: Promise<Reply>): Promise<Reply> {
    const r = await p;
    this.take(r.account);
    this.tell(r.account, r.events);
    return r;
  }

  // --- Accounts -------------------------------------------------------------------

  async create(input: AccountInput): Promise<PaperAccount> {
    const { account } = await this.change(send<Reply>('POST', '/api/paper/accounts', input));
    if (account.kind === 'paper') this.select(account.id);
    return account;
  }
  patch = (id: string, input: AccountInput): Promise<Reply> => this.change(send('PATCH', url(id), input));
  reset(id: string, input: AccountInput = {}): Promise<Reply> {
    this.histories.delete(id);
    return this.change(send('POST', url(id, '/reset'), input));
  }
  async remove(id: string): Promise<void> {
    await send('DELETE', url(id));
    if (this.accounts.delete(id)) this.update();
  }
  backups = async (): Promise<Backup[]> => (await request<{ backups: Backup[] | null }>('/api/paper/backups')).backups ?? [];
  async restore(file: string): Promise<void> {
    const { account } = await this.change(send<Reply>('POST', `/api/paper/backups/${enc(file)}/restore`));
    this.select(account.id);
  }

  /** The long lists; asked for again only when the account has moved on. */
  history(a: PaperAccount): Promise<History> {
    const key = `${a.resetAt}:${a.fillSeq}:${a.closed}:${a.rev}`;
    const known = this.histories.get(a.id);
    if (known?.key === key) return known.data;
    const data = request<History>(url(a.id, '/history')).then((h) => ({
      ...h,
      history: h.history ?? [],
      fills: h.fills ?? [],
      trades: h.trades ?? [],
      journal: h.journal ?? [],
      ledger: h.ledger ?? [],
      equity: h.equity ?? [],
      payouts: h.payouts ?? [],
    }));
    this.histories.set(a.id, { key, data });
    data.catch(() => this.histories.delete(a.id));
    return data;
  }

  /** Class, tick, contract size and exchange rate of a symbol, and whether it trades now. */
  about = (a: PaperAccount, symbol: string): Promise<About> => request<About>(url(a.id, `/symbol?symbol=${enc(symbol)}`));

  // --- Orders ---------------------------------------------------------------------

  private async feedFor(a: PaperAccount, symbol: string): Promise<{ feed?: Feed }> {
    if (a.kind !== 'replay') return {};
    const c = this.replayChart(symbol);
    const feed = c && (await this.feed?.(c));
    return feed ? { feed } : {};
  }

  async place(a: PaperAccount, r: OrderRequest): Promise<PaperOrder | undefined> {
    const body = { ...r, clientId: r.clientId ?? newId(), ...(await this.feedFor(a, r.symbol)) };
    const { order, account } = await this.change(send<Reply>('POST', url(a.id, '/orders'), body));
    if (order?.status === 'rejected') this.tell(account, [{ kind: 'rejected', order }]);
    return order;
  }
  modify = (a: PaperAccount, id: string, c: OrderChange): Promise<Reply> => this.change(send('PATCH', url(a.id, `/orders/${enc(id)}`), c));
  cancel = (a: PaperAccount, id: string): Promise<Reply> => this.change(send('DELETE', url(a.id, `/orders/${enc(id)}`)));
  cancelAll = (a: PaperAccount, symbol = ''): Promise<Reply> => this.change(send('DELETE', url(a.id, `/orders${symbol ? `?symbol=${enc(symbol)}` : ''}`)));
  async close(a: PaperAccount, symbol: string, o: { qty?: number; reverse?: boolean } = {}): Promise<Reply> {
    return this.change(send('POST', url(a.id, '/close'), { symbol, ...o, clientId: newId(), ...(await this.feedFor(a, symbol)) }));
  }
  async protect(a: PaperAccount, symbol: string, levels: Level[]): Promise<Reply> {
    return this.change(send('POST', url(a.id, '/protect'), { symbol, levels, ...(await this.feedFor(a, symbol)) }));
  }
  /** Bars a replay went through. */
  bars = (a: PaperAccount, feed: Feed): Promise<Reply> => this.change(send('POST', url(a.id, '/bars'), feed));

  // --- Prices ---------------------------------------------------------------------

  /** The last price of a symbol as the account sees it. */
  price(a: PaperAccount | null, symbol: string): number | undefined {
    if (a?.kind === 'replay') {
      const c = this.replayChart(symbol);
      // For a moment a chart still has the bars of the symbol before.
      return (c?.stale ? undefined : c?.data.allSourceBars().at(-1)?.close) ?? a.marks[symbol]?.price;
    }
    return quotes.live(symbol)?.last ?? a?.marks[symbol]?.price;
  }

  unrealized(a: PaperAccount, p: Position): number {
    const f = a.facts[p.symbol];
    return f ? pnl(f, p.qty, p.avg, this.price(a, p.symbol) ?? p.avg) : 0;
  }

  figures(a: PaperAccount): { equity: number; unrealized: number; used: number; available: number } {
    const unrealized = Object.values(a.positions).reduce((s, p) => s + this.unrealized(a, p), 0);
    const equity = a.balance + unrealized;
    return { equity, unrealized, used: a.figures.used, available: Math.max(0, equity - a.figures.used) };
  }

}

export const paper = new PaperService();
