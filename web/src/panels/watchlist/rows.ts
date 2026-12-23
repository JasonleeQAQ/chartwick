import { perFrame } from '../../core/scheduler';
import { h } from '../../ui/dom';

export interface Line {
  key: string;
  height: number;
}

/** Lines beyond the visible ones that are kept, on each side: scrolling a little adds nothing. */
const SPARE = 24;
const NEAR = 6;

/**
 * A scrolling list that only has the lines near the visible ones in the page, so that a thousand
 * scroll as well as ten. Headings (`isHead`) stay at the top while their lines pass.
 */
export class Rows<T extends Line> {
  items: readonly T[] = [];
  /** Upper edge of each line, and behind the last the height of all */
  tops: number[] = [0];
  /** Kept in the page while it is pressed or dragged: a finger loses its touch with the element it began on. */
  private held: HTMLElement | null = null;
  private live = new Map<string, HTMLElement>();
  private from = 0;
  private to = 0;
  private readonly before = h('div', { class: 'wl-gap' });
  private readonly between = h('div', { class: 'wl-gap' });
  private readonly after = h('div', { class: 'wl-gap' });
  private readonly onScroll = perFrame(() => this.moved());

  constructor(
    readonly el: HTMLElement,
    private readonly o: {
      /** Makes the element of a line, or brings the one it has up to date. */
      draw(item: T, old: HTMLElement | undefined): HTMLElement;
      isHead(item: T): boolean;
      /** Other lines are visible */
      seen(items: readonly T[]): void;
      empty(): HTMLElement | null;
    },
  ) {
    el.addEventListener('scroll', this.onScroll, { passive: true });
  }

  set(items: readonly T[]): void {
    this.items = items;
    this.tops = [0];
    for (const it of items) this.tops.push(this.tops[this.tops.length - 1] + it.height);
    this.draw();
  }

  /** The line at a height inside the list. */
  indexAt(y: number): number {
    let lo = 0;
    let hi = this.items.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.tops[mid] <= y) lo = mid;
      else hi = mid - 1;
    }
    return Math.max(lo, 0);
  }

  /** Height inside the list of a point of the window. */
  local = (clientY: number): number => clientY - this.el.getBoundingClientRect().top + this.el.scrollTop;

  element = (key: string): HTMLElement | undefined => this.live.get(key);

  /** Scrolls a line into view, below the heading that stays at the top. */
  reveal(i: number): void {
    const it = this.items[i];
    if (!it) return;
    const head = this.items.slice(0, i).filter(this.o.isHead).pop()?.height ?? 0;
    const top = this.tops[i] - (this.o.isHead(it) ? 0 : head);
    if (top < this.el.scrollTop) this.el.scrollTop = top;
    else if (this.tops[i + 1] > this.el.scrollTop + this.el.clientHeight) this.el.scrollTop = this.tops[i + 1] - this.el.clientHeight;
    this.moved();
  }

  /** Makes all elements anew. */
  forget(): void {
    this.live = new Map();
  }

  hold(el: HTMLElement | null): void {
    this.held = el;
    if (!el) this.draw();
  }

  destroy(): void {
    this.onScroll.cancel();
    this.el.removeEventListener('scroll', this.onScroll);
  }

  private visible(): [number, number] {
    const top = this.el.scrollTop;
    // Not on screen yet: as if it were as high as the window.
    const height = this.el.clientHeight || window.innerHeight;
    return [this.indexAt(top), Math.min(this.items.length, this.indexAt(top + height) + 1)];
  }

  private moved(): void {
    const [a, b] = this.visible();
    if ((a - NEAR < this.from && this.from > 0) || (b + NEAR > this.to && this.to < this.items.length)) this.draw();
    else this.o.seen(this.items.slice(a, b));
  }

  private draw(): void {
    const [a, b] = this.visible();
    this.from = Math.max(0, a - SPARE);
    this.to = Math.min(this.items.length, b + SPARE);
    let head = this.from;
    while (head >= 0 && !(this.items[head] && this.o.isHead(this.items[head]))) head--;
    const outside = head >= 0 && head < this.from;
    const next = new Map<string, HTMLElement>();
    const draw = (it: T): HTMLElement => {
      const el = this.o.draw(it, this.live.get(it.key));
      next.set(it.key, el);
      return el;
    };
    const first = outside ? head : this.from;
    this.before.style.height = `${this.tops[first]}px`;
    this.after.style.height = `${this.tops[this.tops.length - 1] - this.tops[this.to]}px`;
    const list: HTMLElement[] = [this.before];
    if (outside) {
      this.between.style.height = `${this.tops[this.from] - this.tops[head + 1]}px`;
      list.push(draw(this.items[head]), this.between);
    }
    for (let i = this.from; i < this.to; i++) list.push(draw(this.items[i]));
    list.push(this.after);
    const empty = this.o.empty();
    if (empty) list.push(empty);
    if (this.held && !list.includes(this.held)) list.push(this.held);
    this.held?.classList.toggle('wl-held', this.held === list[list.length - 1]);
    this.live = next;
    this.place(list);
    this.o.seen(this.items.slice(a, b));
  }

  /** Leaves elements that are in their place alone: one that is taken out loses the focus and the press on it. */
  private place(list: readonly HTMLElement[]): void {
    const wanted = new Set<Element>(list);
    for (const el of Array.from(this.el.children)) if (!wanted.has(el) && !el.hasAttribute('data-stay')) el.remove();
    let at = this.el.firstElementChild;
    for (const el of list) {
      while (at?.hasAttribute('data-stay')) at = at.nextElementSibling;
      if (at === el) at = at.nextElementSibling;
      else this.el.insertBefore(el, at);
    }
  }
}
