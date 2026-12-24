import { perFrame } from '../../core/scheduler';
import { h } from '../../ui/dom';
import { PAGE } from './data';
import { Kept } from './place';
import type { StockReply, StockRow } from './types';

const ROW = 38;
const SPARE = 12;

export interface GridOptions {
  /** One request for rows from `offset` on */
  load(offset: number, signal: AbortSignal): Promise<StockReply>;
  head(): HTMLElement;
  row(r: StockRow): HTMLElement;
  /** Least width of a row; a narrower table scrolls sideways. */
  width(): number;
  answered(r: StockReply): void;
  failed(err: Error): void;
  chosen(r: StockRow): void;
  opened(r: StockRow): void;
  /** Tiles beside each other instead of a row for each: the least width and the height of one. null for rows */
  tiles?(room: { wide: number; high: number }): { least: number; high: number; across?: number } | null;
  /** Says what the table is of: with the same said again, it begins where it was left. */
  place?(): string;
  /** What is in the page now, after each time it was drawn */
  drawn?(live: ReadonlyMap<string, Shown>): void;
}

export interface Shown {
  el: HTMLElement;
  row: StockRow;
}

interface Left {
  top: number;
  left: number;
  total: number;
}
const places = new Kept<Left>();

/** A long table: only the rows near the visible ones are in the page, and only their parts are asked for. */
export class Grid {
  readonly el: HTMLElement;
  private readonly body = h('div', { class: 'mk-body', role: 'rowgroup' });
  private headEl: HTMLElement;
  private pages = new Map<number, StockRow[]>();
  private asking = new Map<number, AbortController>();
  /** Pages of the answers before, shown until the new ones are there */
  private stale = new Set<number>();
  private live = new Map<string, Shown>();
  /** Height of a line, and how many are beside each other in it */
  private high = ROW;
  private per = 1;
  private total = 0;
  private current = '';
  /** Several rows, chosen with Shift or Ctrl; menus are about all of them. */
  private picked = new Set<string>();
  private from = '';
  /** Where to begin, until the table is in the page and can be scrolled */
  private goal: Left | null;
  /** Another question was put: what is shown is not its answer, whatever becomes of it. */
  private other = false;
  private readonly draw = perFrame(() => this.render());
  private readonly size = new ResizeObserver(() => {
    const { per } = this;
    this.fit();
    const fits = per === this.per;
    this.begin();
    this.per = per;
    if (fits) this.draw();
    else this.redraw();
  });

  constructor(private readonly o: GridOptions) {
    this.goal = (o.place && places.get(o.place())) ?? null;
    this.total = this.goal?.total ?? 0;
    this.headEl = o.head();
    this.el = h('div', { class: 'mk-grid', role: 'grid', tabIndex: 0 }, this.headEl, this.body);
    this.fit();
    this.el.addEventListener('scroll', this.draw, { passive: true });
    this.el.addEventListener('keydown', (ev) => this.key(ev));
    this.body.addEventListener('click', (ev) => {
      const r = this.rowOf(ev.target as Node);
      if (!r) return;
      if (ev.shiftKey) this.pickTo(r.symbol);
      else if (ev.ctrlKey || ev.metaKey) this.pick(r.symbol);
      else {
        this.unpick();
        // A tile is a chart already: a click opens the large one.
        this.choose(r.symbol, this.high === ROW);
        if (this.high !== ROW) o.opened(r);
      }
    });
    this.body.addEventListener('dblclick', (ev) => {
      const r = this.rowOf(ev.target as Node);
      if (r) o.opened(r);
    });
    this.size.observe(this.el);
  }

  rowOf(node: Node): StockRow | undefined {
    const key = (node as Element).closest<HTMLElement>('.mk-row')?.dataset.symbol;
    return key === undefined ? undefined : this.live.get(key)?.row;
  }

  /** Other conditions or another order: from the top. */
  reset(): void {
    this.goal = null;
    this.other = true;
    this.el.scrollTop = 0;
    this.unpick();
    this.refresh();
  }

  /** Asks again for what is on screen. */
  refresh(): void {
    this.asking.forEach((a) => a.abort());
    this.asking.clear();
    this.stale = new Set(this.pages.keys());
    this.el.classList.add('busy');
    const pages = this.wanted();
    for (const p of pages.length > 0 ? pages : [0]) this.ask(p);
  }

  /** Other columns, or tiles instead of rows: everything is drawn anew, from the same place on. */
  redraw(): void {
    const first = Math.floor(this.el.scrollTop / this.high) * this.per;
    this.fit();
    this.body.style.height = `${this.lines() * this.high}px`;
    this.el.scrollTop = Math.floor(first / this.per) * this.high;
    const head = this.o.head();
    this.headEl.replaceWith(head);
    this.headEl = head;
    this.live.forEach((x) => x.el.remove());
    this.live.clear();
    this.render();
  }

  private fit(): void {
    this.el.style.setProperty('--mk-width', `${this.o.width()}px`);
    const wide = this.el.clientWidth || window.innerWidth;
    const tiles = this.o.tiles?.({ wide, high: this.el.clientHeight || window.innerHeight });
    this.el.classList.toggle('tiles', Boolean(tiles));
    this.high = tiles?.high ?? ROW;
    this.el.style.setProperty('--tile-high', `${this.high}px`);
    this.per = tiles ? (tiles.across ?? Math.max(1, Math.floor(wide / tiles.least))) : 1;
  }

  private lines(): number {
    return Math.ceil(this.total / this.per);
  }

  mark(symbol: string): void {
    this.current = symbol;
    this.live.forEach((x, key) => this.look(x.el, key));
  }

  destroy(): void {
    const { scrollTop: top, scrollLeft: left } = this.el;
    if (this.o.place && (top > 0 || left > 0)) places.set(this.o.place(), { top, left, total: this.total });
    else if (this.o.place && this.el.isConnected && !this.goal) places.drop(this.o.place());
    this.asking.forEach((a) => a.abort());
    this.size.disconnect();
    this.draw.cancel();
  }

  /** In the page now: to where it was left. */
  private begin(): void {
    if (!this.goal || this.el.clientHeight === 0) return;
    this.body.style.height = `${this.lines() * this.high}px`;
    this.el.scrollTop = this.goal.top;
    this.el.scrollLeft = this.goal.left;
    this.goal = null;
  }

  private look(el: HTMLElement, key: string): void {
    el.classList.toggle('current', key === this.current);
    el.classList.toggle('picked', this.picked.has(key));
    el.setAttribute('aria-selected', String(this.picked.size > 0 ? this.picked.has(key) : key === this.current));
  }

  private range(): [number, number] {
    const top = Math.floor((this.goal?.top ?? this.el.scrollTop) / this.high);
    const n = Math.ceil((this.el.clientHeight || window.innerHeight) / this.high);
    const spare = this.high === ROW ? SPARE : 2;
    return [Math.max(0, Math.min(top, this.lines() - 1) - spare) * this.per, Math.min(this.total, (top + n + spare) * this.per)];
  }

  private wanted(): number[] {
    const [a, b] = this.range();
    const out: number[] = [];
    for (let p = Math.floor(a / PAGE); p * PAGE < b; p++) out.push(p);
    return out;
  }

  private ask(p: number): void {
    const stop = new AbortController();
    this.asking.set(p, stop);
    this.o.load(p * PAGE, stop.signal).then(
      (r) => {
        if (stop.signal.aborted) return;
        this.asking.delete(p);
        this.stale.delete(p);
        this.pages.set(p, r.rows);
        this.total = r.total;
        // What lies behind the new end is gone.
        for (const q of this.pages.keys()) if (q * PAGE >= Math.max(r.total, 1)) this.pages.delete(q);
        if (this.asking.size === 0) {
          this.other = false;
          this.el.classList.remove('busy');
        }
        this.o.answered(r);
        this.render();
      },
      (err: Error) => {
        if (stop.signal.aborted) return;
        this.asking.delete(p);
        if (!this.other) this.el.classList.remove('busy');
        this.o.failed(err);
      },
    );
  }

  private render(): void {
    this.body.style.height = `${this.lines() * this.high}px`;
    this.el.setAttribute('aria-rowcount', String(this.total + 1));
    const [a, b] = this.range();
    const next = new Map<string, Shown>();
    for (let i = a; i < b; i++) {
      const row = this.pages.get(Math.floor(i / PAGE))?.[i % PAGE];
      if (!row || next.has(row.symbol)) continue;
      const old = this.live.get(row.symbol);
      const el = old?.row === row ? old.el : this.o.row(row);
      if (old && old.el !== el) old.el.replaceWith(el);
      const line = Math.floor(i / this.per);
      el.style.transform = `translate(${(i % this.per) * 100}%, ${line * this.high}px)`;
      if (this.high !== ROW) el.style.width = `${100 / this.per}%`;
      el.setAttribute('aria-rowindex', String(i + 2));
      this.look(el, row.symbol);
      if (!el.isConnected) this.body.append(el);
      next.set(row.symbol, { el, row });
    }
    this.live.forEach((x, key) => next.has(key) || x.el.remove());
    this.live = next;
    this.o.drawn?.(next);
    for (const p of this.wanted()) if ((!this.pages.has(p) || this.stale.has(p)) && !this.asking.has(p) && p * PAGE < this.total) this.ask(p);
  }

  private at(i: number): StockRow | undefined {
    return this.pages.get(Math.floor(i / PAGE))?.[i % PAGE];
  }

  private choose(symbol: string, tell: boolean): void {
    this.mark(symbol);
    const r = this.live.get(symbol)?.row;
    if (r && tell) this.o.chosen(r);
  }

  private indexOf(symbol: string): number {
    for (const [p, rows] of this.pages) {
      const i = rows.findIndex((r) => r.symbol === symbol);
      if (i >= 0) return p * PAGE + i;
    }
    return -1;
  }

  private key(ev: KeyboardEvent): void {
    if (ev.target !== this.el || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const i = this.indexOf(this.current);
    const { per, high } = this;
    const screen = Math.max(1, Math.floor(this.el.clientHeight / high) - (high === ROW ? 2 : 1)) * per;
    const beside = high === ROW ? {} : { ArrowRight: i + 1, ArrowLeft: i - 1 };
    const to = ({ ArrowDown: i < 0 ? 0 : i + per, ArrowUp: i < per ? Math.max(i, 0) : i - per, PageDown: i + screen, PageUp: i - screen, Home: 0, End: this.total - 1, ...beside } as Record<string, number>)[ev.key];
    if (ev.key === 'Escape' && this.picked.size > 0) this.unpick();
    else if (ev.key === 'Enter' && i >= 0) {
      const r = this.at(i);
      if (r) this.o.opened(r);
    } else if (to === undefined || this.total === 0) return;
    else {
      const n = Math.max(0, Math.min(this.total - 1, to));
      const top = Math.floor(n / per) * high;
      const room = this.el.clientHeight - this.headEl.offsetHeight;
      if (top < this.el.scrollTop) this.el.scrollTop = top;
      else if (top + high > this.el.scrollTop + room) this.el.scrollTop = top + high - room;
      this.render();
      const r = this.at(n);
      if (r) this.choose(r.symbol, true);
    }
    ev.preventDefault();
    ev.stopPropagation();
  }

  /** The chosen rows in their order, when there are several and `symbol` is one of them */
  several(symbol: string): string[] | null {
    if (this.picked.size < 2 || !this.picked.has(symbol)) return null;
    return [...this.picked].sort((a, b) => this.indexOf(a) - this.indexOf(b));
  }

  unpick(): void {
    this.picked.clear();
    this.from = '';
    this.mark(this.current);
  }

  private pick(symbol: string): void {
    // The first one is the row that was clicked before.
    if (this.picked.size === 0 && this.indexOf(this.current) >= 0) this.picked.add(this.current);
    if (!this.picked.delete(symbol)) this.picked.add(symbol);
    this.from = symbol;
    this.mark(this.current);
  }

  private pickTo(symbol: string): void {
    const a = this.indexOf(this.from || this.current);
    const b = this.indexOf(symbol);
    if (a < 0) return this.pick(symbol);
    this.from ||= this.current;
    this.picked.clear();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
      const r = this.at(i);
      if (r) this.picked.add(r.symbol);
    }
    this.mark(this.current);
  }

  /** The element of the row the menu key is about */
  focused(): HTMLElement | undefined {
    return this.live.get(this.current)?.el;
  }
}
