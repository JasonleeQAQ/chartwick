import { Emitter, type Unsub } from '../../core/events';
import { formatPct, formatPrice } from '../../core/format';
import type { QuoteItem, Watchlist } from '../../net/types';
import { setText } from '../../ui/dom';
import type { Item, RowItem } from './model';
import type { Rows } from './rows';

export interface Column {
  id: string;
  /** Class of its cells */
  cls: string;
  title: string;
  write(el: HTMLElement, q: QuoteItem | undefined, symbol: string): void;
}

export const signClass = (v: number | undefined): string => (v === undefined ? 'muted' : v > 0 ? 'up' : v < 0 ? 'down' : '');

export const LAST: Column = {
  id: 'last',
  cls: 'wl-price',
  title: 'watch.col.last',
  write(el, q) {
    setText(el, q ? formatPrice(q.last) : '—');
    el.classList.toggle('muted', !q);
  },
};
export const CHG: Column = {
  id: 'chg',
  cls: 'wl-chg',
  title: 'watch.col.chg',
  write(el, q) {
    setText(el, q ? formatPct(q.chg) : '—');
    el.className = `wl-chg ${signClass(q?.chg)}`;
  },
};

/** How the list is shown. The first picture has a plain one; display.ts brings that of the user. */
export interface Look {
  columns: readonly Column[];
  /** Widths of symbol and columns, as `grid-template-columns` */
  grid: string;
  /** Narrower than this the list scrolls sideways */
  min?: number;
  cards: boolean;
  logo: boolean;
  /** Of the company, as far as it is known */
  nameOf?(symbol: string): string | undefined;
  /** Lines of the list, in the order they are shown */
  lines(w: Watchlist | undefined, heights: { row: number; head: number }): Item[];
  /** Fills the line of column heads. */
  heads?(el: HTMLElement): void;
  /** Adds to a row what is beside its name. */
  finish?(row: HTMLElement, sym: HTMLElement, it: RowItem): void;
}

/** The list on screen, for the parts that load after it: choosing, keys, dragging. */
export interface WatchView {
  rows: Rows<Item>;
  /** Between the column heads and the list */
  bar: HTMLElement;
  /** Asked before a click on a row opens it; true when the click was for something else. */
  onClick: ((row: RowItem, ev: MouseEvent) => boolean) | null;
  use(look: Look): void;
  /** Other widths, while an edge is dragged */
  resize(to: Pick<Look, 'grid' | 'min'>): void;
  redraw(): void;
  /** The row has the keyboard; scrolls to it. */
  focus(symbol: string): void;
}

let current: WatchView | null = null;
const events = new Emitter<{ view: WatchView | null }>();

export const watchView = {
  get: (): WatchView | null => current,
  set(v: WatchView | null): void {
    current = v;
    events.emit('view', v);
  },
  /** Runs for the view there is and for later ones; `fn` may give back what ends it. */
  each(fn: (v: WatchView) => Unsub): Unsub {
    let end = current ? fn(current) : null;
    const off = events.on('view', (v) => {
      end?.();
      end = v ? fn(v) : null;
    });
    return () => {
      off();
      end?.();
    };
  },
};
