import { t } from '../../../core/i18n';
import type { TileCell, TileObject, TileTable } from '../../../net/types';
import { toCss, type Rgba } from '../../../ui/color';
import { h, setText, setTip } from '../../../ui/dom';
import { icon } from '../../../ui/icons';
import type { Sort } from '../model';
import { readable, tapForTips } from '../table-view';
import type { TileHandle } from './handle';
import { cellText, columnsOf, nextSort, orderBy, rowsOf, tableTexts, type TileRow, type TileStyle } from './model';

const LOOK = ['tc', 'bg', 'tooltip'] as const;

const isNumber = (c: TileCell): boolean => c.v !== undefined || c.na === true;

interface Shown {
  el: HTMLElement;
  text: HTMLElement;
  of: TileCell | undefined;
}

/** The table of a tile: a row of heads that stays in sight, and rows in an order the user can choose. */
export class TableTile implements TileHandle {
  readonly kind = 'table';
  readonly el: HTMLElement;
  private readonly table = h('table', { class: 'out-table tile-table' });
  private of: TileTable = { cols: 0, rows: 0, cells: [] };
  private rows: TileRow[] = [];
  private order: number[] = [];
  private cols: number[] = [];
  private style: TileStyle = { decimals: 2, time: { zone: 'UTC' } };
  private panel: Rgba = { r: 0, g: 0, b: 0, a: 1 };
  private look = '';
  private shape = '';
  private body: Shown[][] = [];
  private heads: Array<{ col: number; th: HTMLElement }> = [];
  private readonly at = new WeakMap<Element, { col: number; text: string }>();

  constructor(
    public sort: Sort | null,
    private readonly own: Map<number, boolean>,
    private readonly chosen: (sort: Sort | null, own: ReadonlyMap<number, boolean>) => void,
  ) {
    this.el = h('div', { class: 'tile-body tile-scroll', tabIndex: 0 }, this.table);
    tapForTips(this.table);
  }

  get marked(): boolean {
    const s = document.getSelection();
    return s !== null && !s.isCollapsed && s.rangeCount > 0 && s.getRangeAt(0).intersectsNode(this.table);
  }

  texts = (): string[][] => tableTexts(this.of, this.rows, this.order, this.cols, this.style);

  /** The cell or the head at an element, and whether its column sorts */
  cellAt(el: Element): { col: number | null; text: string; el: Element } {
    const td = el.closest('td, th');
    const at = td ? this.at.get(td) : undefined;
    return { col: at && this.of.heads?.[at.col]?.sortable ? at.col : null, text: at?.text ?? '', el: td?.querySelector('.out-text') ?? this.table };
  }

  setSort(s: Sort | null): void {
    this.sort = s;
    this.chosen(s, this.own);
    this.draw();
  }

  columns(): Array<{ col: number; title: string; shown: boolean }> {
    return (this.of.heads ?? []).map((x, col) => ({ col, title: x.title, shown: this.cols.includes(col) }));
  }

  toggleColumn(col: number): void {
    const shown = !this.cols.includes(col);
    if (!shown && this.cols.length === 1) return;
    if (shown === !this.of.heads?.[col]?.hidden) this.own.delete(col);
    else this.own.set(col, shown);
    if (!shown && this.sort?.col === col) this.sort = null;
    this.chosen(this.sort, this.own);
    this.draw();
  }

  update(o: TileObject, style: TileStyle, panel: Rgba): void {
    if (!o.table) return;
    const look = JSON.stringify([style, toCss(panel)]);
    if (o.table === this.of && look === this.look) return;
    if (o.table !== this.of) this.rows = rowsOf(o.table);
    if (look !== this.look) this.shape = ''; // all is written anew
    this.of = o.table;
    this.style = style;
    this.panel = panel;
    this.look = look;
    this.draw();
  }

  destroy(): void {}

  private draw(): void {
    const { of, rows } = this;
    this.cols = columnsOf(of, this.own);
    if (this.sort && !of.heads?.[this.sort.col]?.sortable) this.sort = null;
    this.order = orderBy(rows, this.sort);
    const shape = JSON.stringify([this.cols, rows.length, of.grid, of.heads]);
    if (shape !== this.shape) {
      this.shape = shape;
      this.build();
    }
    this.order.forEach((from, i) => this.cols.forEach((col, k) => this.fill(this.body[i][k], col, rows[from][col])));
    for (const { col, th } of this.heads) {
      const cells = rows.map((r) => r[col]).filter((c) => c !== undefined);
      th.classList.toggle('num', cells.length > 0 && cells.every(isNumber));
      const dir = this.sort?.col === col ? this.sort.dir : null;
      th.classList.toggle('sorted', dir !== null);
      th.classList.toggle('asc', dir === 'asc');
      if (dir) th.setAttribute('aria-sort', dir === 'asc' ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    }
  }

  private build(): void {
    const { of, cols } = this;
    this.heads = [];
    const head = of.heads && h('thead', null, h('tr', null, cols.map((col) => {
      const x = (of.heads ?? [])[col];
      const text = h('span', { class: 'out-text' }, x.title);
      const th = h('th', { scope: 'col', data: { col: String(col) } }, x.sortable ? h('button', { type: 'button', class: 'th-btn', on: { click: () => this.setSort(nextSort(this.sort, col, this.rows)) } }, text, icon('chevron-down', 'th-arrow')) : text);
      this.at.set(th, { col, text: x.title });
      this.heads.push({ col, th });
      return th;
    })));
    this.body = this.rows.map(() => cols.map(() => {
      const text = h('span', { class: 'out-text' });
      return { el: h('td', null, text), text, of: undefined };
    }));
    const body = h('tbody', null, this.body.map((r) => h('tr', null, r.map((x) => x.el))));
    if (this.rows.length === 0) body.append(h('tr', null, h('td', { class: 'out-none', colSpan: Math.max(1, cols.length) }, t('output.empty'))));
    this.table.classList.toggle('grid', of.grid === true);
    this.table.replaceChildren(...(head ? [head] : []), body);
    for (const r of this.body) for (const x of r) this.paint(x, undefined);
  }

  private fill(x: Shown, col: number, c: TileCell | undefined): void {
    const text = cellText(c, this.of.heads?.[col]?.format, this.style);
    setText(x.text, text);
    this.at.set(x.el, { col, text });
    x.el.classList.toggle('num', c !== undefined && isNumber(c));
    if (x.of !== c && LOOK.some((k) => x.of?.[k] !== c?.[k])) this.paint(x, c);
    x.of = c;
  }

  private paint({ el }: Shown, c: TileCell | undefined): void {
    el.style.background = c?.bg ?? '';
    el.style.color = c?.tc || c?.bg ? readable(c.tc, [c.bg], this.panel) : '';
    if (c?.tooltip) setTip(el, c.tooltip);
    else delete el.dataset.tip;
  }
}
