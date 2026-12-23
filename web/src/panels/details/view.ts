import { deribit } from '../../features/options/coins';
import { charts } from '../../chart/host';
import { Disposer } from '../../core/events';
import { perFrame } from '../../core/scheduler';
import { workspace } from '../../layout/workspace';
import { quotes } from '../../net/market';
import { h } from '../../ui/dom';
import type { PanelInstance } from '../registry';
import '../watchlist/display-messages';
import type { Block } from './block';
import { makeBlocks } from './blocks';
import { book } from './book';
import './details.css';
import './company.css';
import './messages';
import './company-messages';
import { segmentsOffer } from './offer';
import { Room } from './room';
import { detailSettings } from './settings';

/** The arrow keys go through a list faster than anybody reads. */
const REST_MS = 150;
const CLOCK_MS = 20_000;

/** All that is known of the chart's symbol, block by block. */
export function createDetails(host: HTMLElement): PanelInstance {
  const off = new Disposer();
  const scroll = h('div', { class: 'dt', tabIndex: -1 });
  host.append(scroll);
  let symbol = '';
  let width = 0;
  let quoted = (): void => undefined;
  let wait = 0;

  const due = new Set<Room>();
  const flush = perFrame(() => {
    const list = Array.from(due);
    due.clear();
    if (width > 0 && symbol) list.forEach((r) => r.draw());
  });
  const redraw = (which: (r: Room) => boolean): void => {
    for (const r of rooms) if (which(r)) due.add(r);
    flush();
  };
  const drawAll = (): void => redraw(() => true);
  const again = (id: Block['id']) => (): void => redraw((r) => r.block.id === id);
  const rooms = makeBlocks(again).map((b) => new Room(b, { symbol: () => symbol, width: () => width }));
  scroll.append(...rooms.map((r) => r.el));

  const tick = perFrame(() => {
    const q = quotes.get(symbol);
    if (width > 0) rooms.forEach((r) => r.tick?.(q));
  });
  /** Asks for prices only while the panel can be seen. */
  const listen = (): void => {
    quoted();
    quoted = width > 0 && symbol ? quotes.subscribe([symbol], () => tick()) : () => undefined;
  };
  const follow = (): void => {
    const next = charts.active()?.symbol ?? '';
    // Before the comparison: back at the symbol shown, one passed on the way must not come after all.
    window.clearTimeout(wait);
    if (next === symbol) return;
    wait = window.setTimeout(
      () => {
        symbol = next;
        scroll.scrollTop = 0;
        listen();
        drawAll();
      },
      symbol ? REST_MS : 0,
    );
  };

  let set = detailSettings.get();
  /** Only what a setting is about is drawn again. */
  const settle = (): void => {
    const was = set;
    set = detailSettings.get();
    const now = set;
    const differs = (...keys: Array<keyof typeof now>): boolean => keys.some((k) => JSON.stringify(was[k]) !== JSON.stringify(now[k]));
    redraw(({ block: { id } }) => {
      if (id === 'price') return false;
      if (was.hidden.includes(id) !== now.hidden.includes(id)) return true;
      return (
        (id === 'rating' && differs('tf', 'votes')) ||
        (id === 'seasons' && differs('seasons', 'years')) ||
        (id === 'financials' && differs('reports')) ||
        (id === 'segments' && differs('axis')) ||
        (id === 'dividends' && differs('dividends'))
      );
    });
  };
  const size = new ResizeObserver(() => {
    const now = scroll.clientWidth;
    if (now === width) return;
    const shown = width === 0 || now === 0;
    width = now;
    if (shown) listen();
    drawAll();
  });
  size.observe(scroll);
  // Prices without news still need another word when the market closes, and figures grow old.
  const clock = window.setInterval(() => {
    if (document.hidden || width === 0 || !symbol) return;
    tick();
    const { tf } = detailSettings.get();
    book.get('stats', symbol);
    if (symbol.startsWith('US:')) book.get('market', symbol);
    book.get('rating', symbol, tf);
  }, CLOCK_MS);
  off.add(
    workspace.events.on('active', follow),
    book.events.on('changed', (x) => {
      if (x.symbol === symbol) redraw((r) => r.kinds.has(x.kind));
    }),
    detailSettings.on(settle),
    deribit.changed(settle),
    segmentsOffer.changed(() => redraw((r) => r.block.id === 'segments')),
    () => size.disconnect(),
    () => window.clearInterval(clock),
    () => window.clearTimeout(wait),
    () => quoted(),
    () => scroll.remove(),
  );
  void segmentsOffer.ask();
  follow();
  return { destroy: () => off.dispose() };
}
