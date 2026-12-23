import { getEvents, type CorporateEvent } from '../../chart/events/source';
import { SessionClock } from '../../chart/sessions';
import { formatPct, formatPrice, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { getBars, getSeriesInfo } from '../../net/api';
import type { BarsResponse } from '../../net/types';
import { h, setText, setTip } from '../../ui/dom';
import type { MarketFacts } from './api';
import { signOf, type Ctx } from './block';

/**
 * No free source has prices of US stocks between 20:00 and 04:00 New York (docs/DATA-SOURCES.md).
 * The futures of the two indices trade then; how far they went since the stocks' last regular close is shown as just that.
 */
export interface Future {
  symbol: 'CME:ES' | 'CME:NQ';
  index: 'S&P 500' | 'Nasdaq-100';
}

export interface FutureMove {
  /** At the last regular close of the stock market */
  from: number;
  to: number;
  /** Minutes its prices are late */
  late: number;
}

const ES: Future = { symbol: 'CME:ES', index: 'S&P 500' };
const NQ: Future = { symbol: 'CME:NQ', index: 'Nasdaq-100' };
const FUNDS: Record<string, Future> = { 'TVC:SPX': ES, 'US:SPY': ES, 'US:IVV': ES, 'US:VOO': ES, 'TVC:IXIC': NQ, 'US:QQQ': NQ, 'US:QQQM': NQ };
const BAR = 900;
const DAY = 86_400;

/** The future of the index the symbol is, follows, or is a member of. */
export const futureOf = (symbol: string, m?: Pick<MarketFacts, 'index' | 'ndx'> | null): Future | null =>
  FUNDS[symbol] ?? (!symbol.startsWith('US:') ? null : m?.ndx ? NQ : m?.index === '500' ? ES : null);

/** Of the US stock market, for an index too: that has no calendar of its own. */
const market = new SessionClock({ symbol: 'US:SPY', kind: 'stock', timezone: 'America/New_York', hours: { regular: [['09:30', '16:00']], extended: [], weekend: false, allDay: false } });

/** When the stock market last closed; null while it is open. */
export function lastClose(now: number): number | null {
  if (market.phase(now) === 'regular') return null;
  for (let d = market.dayAt(now), n = 0; n < 12; n++, d--) {
    const w = market.on(d, 'regular').at(-1);
    if (w && w.to <= now) return w.to;
  }
  return null;
}

/** Whether the series went over to the next contract in between: prices of two contracts cannot be compared. */
export function rolled(events: readonly CorporateEvent[], close: number, now: number): boolean {
  // The session of a day begins at 18:00 of the evening before.
  const session = market.dayAt(now + 6 * 3600);
  return events.some((e) => {
    const day = Date.parse(e.date) / 1000 / DAY;
    return e.kind === 'roll' && day > market.dayAt(close) && day <= session;
  });
}

/** From the end of the bar at the close to the newest one; null where either is not there. */
export function moveOf({ t: at, c }: Pick<BarsResponse, 't' | 'c'>, close: number, late = 0): FutureMove | null {
  const from = c[at.indexOf(close - BAR)];
  const to = c.at(-1);
  return from > 0 && to !== undefined && to > 0 && at[at.length - 1] >= close ? { from, to, late } : null;
}

/** `arg` is the future and the close: "CME:ES@1798056000" */
export async function loadFuture(arg: string): Promise<FutureMove | null> {
  const [symbol, sec] = arg.split('@');
  const close = Number(sec);
  const [bars, info, events] = await Promise.all([getBars(symbol, '15m', { limit: 600, session: 'eth' }), getSeriesInfo(symbol, '15m'), getEvents(symbol, new AbortController().signal)]);
  if (events.status === 'unavailable') throw new Error('unavailable');
  if (rolled(events.events ?? [], close, Date.now() / 1000)) return null;
  return moveOf(bars, close, typeof info.delay === 'number' ? info.delay : 0);
}

/** The line under the price, which hides itself while the stock market is open. */
export function futureLine(c: Ctx): { el: HTMLElement; tick(): void } {
  const name = h('span');
  const value = h('b');
  const symbol = (): string => futureOf(c.symbol, c.symbol.startsWith('US:') ? c.get('market') : null)?.symbol ?? '';
  const el = c.item(h('div', { class: 'dt-ext dt-future', hidden: true }, name, value), () => ({
    label: name.textContent ?? '',
    value: value.textContent ?? '',
    first: symbol() ? [{ command: 'watchlist.open', arg: { symbol: symbol() }, label: 'det.future.open', vars: { symbol: shortSymbol(symbol()) } }] : [],
  }));
  return {
    el,
    tick() {
      const close = lastClose(Date.now() / 1000);
      const f = close === null ? null : futureOf(c.symbol, c.symbol.startsWith('US:') ? c.get('market') : null);
      const move = f && c.get('future', `${f.symbol}@${close}`);
      el.hidden = !move;
      if (!f || !move || close === null) {
        setText(value, ''); // so that it is not copied with the block
        return;
      }
      const change = move.to / move.from - 1;
      setText(name, t('det.future', { index: f.index }));
      setText(value, formatPct(change));
      value.className = signOf(change);
      const tip = t('det.future.tip', { future: shortSymbol(f.symbol), from: formatPrice(move.from, 2), to: formatPrice(move.to, 2), close: formatLocal(close), symbol: shortSymbol(c.symbol) });
      setTip(el, move.late > 0 ? `${tip} ${t('det.future.late', { n: move.late })}` : tip);
    },
  };
}
