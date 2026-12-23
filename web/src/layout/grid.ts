import { menuTarget } from '../ui/contextmenu';
import { h } from '../ui/dom';
import { createSplitter } from '../ui/splitter';
import { arrangement, inLine, layOut, moveDivider, type Sizes } from './arrangements';

const pct = (v: number): string => `${Math.round(v * 1e6) / 1e4}%`;

/** Places cell elements by an arrangement, with draggable dividers between them. */
export class Grid {
  readonly el = h('div', { class: 'grid' });
  private cells: HTMLElement[] = [];
  private id = '1';
  private sizes: Sizes | undefined;
  private only: number | null = null;

  constructor(private readonly onSizes: (s: Sizes | undefined) => void) {}

  /** `only`: show this one cell over the whole area (maximised, or on phones). */
  set(o: { id: string; sizes?: Sizes; cells: HTMLElement[]; only: number | null }): void {
    this.id = o.id;
    this.sizes = o.sizes;
    this.only = o.only;
    const gone = this.cells.filter((c) => !o.cells.includes(c));
    gone.forEach((c) => c.remove());
    this.cells = o.cells;
    this.el.querySelectorAll('.splitter').forEach((s) => s.remove());
    // Moving an element that is already in place would reload nothing but lose its scroll and focus.
    for (const c of o.cells) if (c.parentElement !== this.el) this.el.append(c);
    const { dividers } = layOut(arrangement(this.id).tree, this.sizes);
    if (this.only === null) {
      dividers.forEach((_, i) => {
        let from: Sizes | undefined;
        this.el.append(
          createSplitter({
            axis: dividers[i].dir === 'row' ? 'x' : 'y',
            onStart: () => {
              from = this.sizes;
              this.el.classList.add('resizing');
            },
            // With Shift those that continue its line move too.
            onDrag: (px, shift) => {
              const { tree } = arrangement(this.id);
              const all = layOut(tree, from).dividers;
              const whole = all[i].dir === 'row' ? this.el.clientWidth : this.el.clientHeight;
              this.sizes = from;
              for (const d of shift ? inLine(all, i) : [all[i]]) this.sizes = moveDivider(tree, this.sizes, d, px / Math.max(whole, 1));
              this.place();
            },
            onEnd: () => {
              this.el.classList.remove('resizing');
              this.onSizes(this.sizes);
            },
            onReset: (shift) => this.reset(i, shift),
          }),
        );
      });
      this.el.querySelectorAll('.splitter').forEach((el, i) => menuTarget(el, () => ({ target: 'layout.divider', data: { i } })));
    }
    this.place();
  }

  /** Is a divider where the arrangement has it? */
  moved = (i: number): boolean => {
    const d = layOut(arrangement(this.id).tree, this.sizes).dividers[i];
    return d !== undefined && this.sizes?.[d.path] !== undefined;
  };

  /** Back to where the arrangement has it; `shift`: with those that continue its line. */
  reset(i: number, shift = false): void {
    const all = layOut(arrangement(this.id).tree, this.sizes).dividers;
    if (!all[i]) return;
    const rest = { ...this.sizes };
    for (const d of shift ? inLine(all, i) : [all[i]]) delete rest[d.path];
    this.sizes = Object.keys(rest).length > 0 ? rest : undefined;
    this.place();
    this.onSizes(this.sizes);
  }

  private place(): void {
    const { cells, dividers } = layOut(arrangement(this.id).tree, this.sizes);
    this.el.classList.toggle('single', this.only !== null || cells.length === 1);
    this.cells.forEach((el, i) => {
      const alone = this.only !== null;
      el.hidden = alone && i !== this.only;
      const b = alone ? { x: 0, y: 0, w: 1, h: 1 } : cells[i];
      if (b) Object.assign(el.style, { left: pct(b.x), top: pct(b.y), width: pct(b.w), height: pct(b.h) });
    });
    this.el.querySelectorAll<HTMLElement>(':scope > .splitter').forEach((el, i) => {
      const d = dividers[i];
      if (!d) return;
      Object.assign(el.style, {
        left: pct(d.x),
        top: pct(d.y),
        ...(d.dir === 'row' ? { height: pct(d.h) } : { width: pct(d.w) }),
      });
    });
  }
}
