import { Emitter, type Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { store } from '../../core/store';
import { isTechnical } from '../../features/markets/technical';
import type { StockReply, StockRow } from '../../features/markets/types';
import { request } from '../../net/api';
import { setText } from '../../ui/dom';
import './display-messages';
import { isHotList, watchlists } from './service';
import { FIGURES, viewSettings, type FigureId } from './settings';
import type { Column } from './view';

/** How a figure is written, as in the tables of the market; loaded with the first column of them. */
let words: typeof import('./figure-words') | null = null;

const MINUTE = 60_000;
/** While the server reads its table, or does not know a list yet that was just made */
const SOON = 5_000;

type Ask = (url: string) => Promise<StockReply>;

/**
 * Figures of the stocks and funds in the list that is shown, out of the tables of the market. What is in
 * neither, as coins and futures, has none.
 */
export class Figures {
  readonly events = new Emitter<{ changed: void }>();
  private rows = new Map<string, StockRow>();
  private list = '';
  private ids: readonly FigureId[] = [];
  private got = false;
  private day = '';
  private turn = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly ask: Ask = (url) => request<StockReply>(url)) {}

  value = (symbol: string, id: FigureId): number | undefined => this.rows.get(symbol)?.[id];
  row = (symbol: string): StockRow | undefined => this.rows.get(symbol);
  get loaded(): boolean {
    return this.got;
  }
  /** Of the newest daily bar the technical ones are worked out of: '2026-12-22', '' when it is not known */
  get asOf(): string {
    return this.day;
  }

  /** What to follow: a list and the figures wanted of it; none of either ends it. */
  follow(list = '', ids: readonly FigureId[] = []): void {
    if (list === this.list && ids.join() === this.ids.join()) return;
    if (list !== this.list) {
      this.rows = new Map();
      this.got = false;
    }
    this.list = list;
    this.ids = ids;
    this.again(0);
  }

  /** Asks once more after `ms`; another call takes its place. */
  again(ms: number): void {
    clearTimeout(this.timer);
    this.turn++;
    if (this.list && this.ids.length > 0) this.timer = setTimeout(() => void this.load(), ms);
  }

  private async load(): Promise<void> {
    // Nobody looks: once more when a minute is over.
    if (document.hidden) return this.again(MINUTE);
    // A list of the movers has none yet: when they come this is asked again.
    if (isHotList(this.list) && watchlists.symbols(this.list).length === 0) return;
    const turn = this.turn;
    const tech = this.ids.filter(isTechnical);
    const both = tech.length < this.ids.length;
    const of = (market: string, cols: string[]): Promise<StockReply | null> => {
      const p = new URLSearchParams(isHotList(this.list) ? { symbols: watchlists.symbols(this.list).join(), limit: '100' } : { list: this.list, limit: '1000' });
      if (cols.length > 0) p.set('cols', cols.join());
      return this.ask(`/api/markets/${market}?${p.toString()}`).catch(() => null);
    };
    // Funds have no technical ones.
    const [stocks, funds] = await Promise.all([of('stocks', tech), both ? of('funds', []) : null]);
    words ??= await import('./figure-words').catch(() => null);
    if (turn !== this.turn) return;
    if (!stocks && !funds) return this.again(SOON);
    // What a table that did not answer said last stays.
    const rows = new Map(stocks && (funds || !both) ? [] : this.rows);
    for (const r of [...(funds?.rows ?? []), ...(stocks?.rows ?? [])]) rows.set(r.symbol, { ...r, ...r.tech });
    this.rows = rows;
    this.got = stocks?.state !== 'reading';
    this.day = stocks?.technical?.day ?? this.day;
    this.events.emit('changed', undefined);
    this.again([stocks, funds].some((x) => x?.state === 'reading') ? SOON : MINUTE);
  }
}

export const figures = new Figures();

export const titleOf = (id: string): string => (isTechnical(id) ? `mkt.col.${id}` : `watch.col.${id}`);

function tipOf(id: FigureId, row: StockRow | undefined): string {
  const own = row && words?.figureTip(id, row);
  if (own) return own;
  if (row?.[id] === undefined) return figures.loaded ? t('watch.fig.none') : '';
  return isTechnical(id) && figures.asOf ? t('watch.fig.day', { day: figures.asOf }) : '';
}

/** A figure as a column of the list */
export const figureColumn = (id: FigureId): Column => ({
  id,
  cls: 'wl-fig',
  title: titleOf(id),
  write(el, _q, symbol) {
    const row = figures.row(symbol);
    const v = row?.[id];
    setText(el, words && row ? words.figureText(id, row) : '—');
    el.className = `wl-fig ${v === undefined ? 'muted' : (words?.figureClass(id, v) ?? '')}`;
    const tip = tipOf(id, row);
    if (tip) el.dataset.tip = tip;
    else delete el.dataset.tip;
  },
});

/** Asks as long as a column of them is shown, and soon after the list has changed. */
export function followFigures(): Unsub {
  const now = (): void => {
    const { cols } = viewSettings.get();
    figures.follow(watchlists.active()?.id, FIGURES.filter((id) => cols.includes(id)));
  };
  now();
  const off = [
    store.subscribe((s) => s.prefs['watch.view'], now),
    store.subscribe((s) => watchlists.active(s)?.id, now),
    // The server hears of it a moment later.
    store.subscribe((s) => watchlists.active(s), () => figures.again(2000)),
  ];
  return () => {
    off.forEach((f) => f());
    figures.follow();
  };
}
