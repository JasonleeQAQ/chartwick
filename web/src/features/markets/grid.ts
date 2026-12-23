import { perFrame } from '../../core/scheduler';
import { h } from '../../ui/dom';
import { PAGE } from './data';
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
}

/** A long table: only the rows near the visible ones are in the page, and only their parts are asked for. */
export class Grid {
  readonly el: HTMLElement;
  private readonly body = h('div', { class: 'mk-body', role: 'rowgroup' });
  private headEl: HTMLElement;
  private pages = new Map<number, StockRow[]>();
  private asking = new Map<number, AbortController>();
  /** Pages of the answers before, shown until the new ones are there */
  private stale = new Set<number>();
  private live = new Map<string, { el: HTMLElement; row: StockRow }>();
  private total = 0;
  private current = '';
  /** Several rows, chosen with Shift or Ctrl; menus are about all of them. */
  private picked = new Set<string>();
  private from = '';
  private readonly draw = perFrame(() => this.render());

  constructor(private readonly o: GridOptions) {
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
        this.choose(r.symbol, true);
      }
    });
    this.body.addEventListener('dblclick', (ev) => {
      const r = this.rowOf(ev.target as Node);
      if (r) o.opened(r);
    });
    new ResizeObserver(this.draw).observe(this.el);
  }

  rowOf(node: Node): StockRow | undefined {
    const key = (node as Element).closest<HTMLElement>('.mk-row')?.dataset.symbol;
    return key === undefined ? undefined : this.live.get(key)?.row;
  }

  /** Other conditions or another order: from the top. */
  reset(): void {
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

  /** Other columns: everything is drawn anew. */
  redraw(): void {
    this.fit();
    const head = this.o.head();
    this.headEl.replaceWith(head);
    this.headEl = head;
    this.live.forEach((x) => x.el.remove());
    this.live.clear();
    this.render();
  }

  private fit(): void {
    this.el.style.setProperty('--mk-width', `${this.o.width()}px`);
  }

  mark(symbol: string): void {
    this.current = symbol;
    this.live.forEach((x, key) => this.look(x.el, key));
  }

  destroy(): void {
    this.asking.forEach((a) => a.abort());
    this.draw.cancel();
  }

  private look(el: HTMLElement, key: string): void {
    el.classList.toggle('current', key === this.current);
    el.classList.toggle('picked', this.picked.has(key));
    el.setAttribute('aria-selected', String(this.picked.size > 0 ? this.picked.has(key) : key === this.current));
  }

  private range(): [number, number] {
    const top = Math.floor(this.el.scrollTop / ROW);
    const n = Math.ceil((this.el.clientHeight || window.innerHeight) / ROW);
    return [Math.max(0, Math.min(top, this.total - 1) - SPARE), Math.min(this.total, top + n + SPARE)];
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
        if (this.asking.size === 0) this.el.classList.remove('busy');
        this.o.answered(r);
        this.render();
      },
      (err: Error) => {
        if (stop.signal.aborted) return;
        this.asking.delete(p);
        this.el.classList.remove('busy');
        this.o.failed(err);
      },
    );
  }

  private render(): void {
    this.body.style.height = `${this.total * ROW}px`;
    this.el.setAttribute('aria-rowcount', String(this.total + 1));
    const [a, b] = this.range();
    const next = new Map<string, { el: HTMLElement; row: StockRow }>();
    for (let i = a; i < b; i++) {
      const row = this.pages.get(Math.floor(i / PAGE))?.[i % PAGE];
      if (!row || next.has(row.symbol)) continue;
      const old = this.live.get(row.symbol);
      const el = old?.row === row ? old.el : this.o.row(row);
      if (old && old.el !== el) old.el.replaceWith(el);
      el.style.transform = `translateY(${i * ROW}px)`;
      el.setAttribute('aria-rowindex', String(i + 2));
      this.look(el, row.symbol);
      if (!el.isConnected) this.body.append(el);
      next.set(row.symbol, { el, row });
    }
    this.live.forEach((x, key) => next.has(key) || x.el.remove());
    this.live = next;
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
    const screen = Math.max(1, Math.floor(this.el.clientHeight / ROW) - 2);
    const to = { ArrowDown: i + 1, ArrowUp: i < 0 ? 0 : i - 1, PageDown: i + screen, PageUp: i - screen, Home: 0, End: this.total - 1 }[ev.key];
    if (ev.key === 'Escape' && this.picked.size > 0) this.unpick();
    else if (ev.key === 'Enter' && i >= 0) {
      const r = this.at(i);
      if (r) this.o.opened(r);
    } else if (to === undefined || this.total === 0) return;
    else {
      const n = Math.max(0, Math.min(this.total - 1, to));
      const top = n * ROW;
      const room = this.el.clientHeight - this.headEl.offsetHeight;
      if (top < this.el.scrollTop) this.el.scrollTop = top;
      else if (top + ROW > this.el.scrollTop + room) this.el.scrollTop = top + ROW - room;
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
