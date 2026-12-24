import type { ChartController } from '../../chart/controller';
import { t } from '../../core/i18n';
import type { TableObject } from '../../net/types';
import { parseColor, toCss, type Rgba } from '../../ui/color';
import { menuTarget } from '../../ui/contextmenu';
import { h, isTouch, setText, setTip } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { pointerTip } from '../../ui/pointer-tip';
import type { TableHandle } from './commands';
import type { CellData } from './menus';
import { gridOf, orderOf, shownOf, textsOf, type Grid, type GridCell, type Sort } from './model';

const over = (top: Rgba, under: Rgba): Rgba => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
const light = ({ r, g, b }: Rgba): number => {
  const f = (v: number): number => ((v /= 255) <= 0.04 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

/** The script chose its colours for the chart. Where the text could not be read on the panel, black or white takes its place. */
export function readable(text: string | undefined, layers: ReadonlyArray<string | undefined>, panel: Rgba): string {
  const under = layers.reduce<Rgba>((below, c) => over(parseColor(c ?? '') ?? { r: 0, g: 0, b: 0, a: 0 }, below), panel);
  const on = light(under);
  const c = parseColor(text ?? '');
  if (c && c.a > 0) {
    const l = light(over(c, under));
    if ((Math.max(l, on) + 0.05) / (Math.min(l, on) + 0.05) >= 2) return toCss(c);
  }
  return on > 0.18 ? '#131722' : '#f0f3fa';
}

/** A finger has no hover: a tap on a cell shows what it has to say. */
export function tapForTips(table: HTMLElement): void {
  if (!isTouch()) return;
  table.addEventListener('click', (ev) => {
    const tip = (ev.target as Element).closest<HTMLElement>('[data-tip]')?.dataset.tip;
    if (!tip) return;
    pointerTip({ text: tip, x: ev.clientX, y: ev.clientY });
    document.addEventListener('pointerdown', () => pointerTip(null), { once: true, capture: true });
  });
}

const sameGrid = (a: Grid, b: Grid): boolean => {
  const shape = (g: Grid): string => JSON.stringify([g.cols, g.numeric, g.sortable, g.heads !== null, [...g.titles, g.heads ?? [], ...g.body].map((r) => r.map((c) => [c.col, c.colSpan, c.rowSpan]))]);
  return shape(a) === shape(b);
};
const LOOK = ['tc', 'bg', 'hAlign', 'bold', 'italic', 'mono', 'tooltip'] as const;
const sameCell = (a: GridCell, b: GridCell): boolean => a.text === b.text && (a.cell === b.cell || LOOK.every((k) => a.cell?.[k] === b.cell?.[k]));

/** One table of a script as text in the page: it can be marked, copied and sorted. New values go into the cells that are there. */
export class TableView implements TableHandle {
  readonly el: HTMLElement;
  private readonly table = h('table', { class: 'out-table' });
  private readonly caption = h('div', { class: 'out-caption' });
  private readonly more = h('div', { class: 'out-more', role: 'note', hidden: true });
  private of: TableObject | null = null;
  private panel: Rgba = { r: 0, g: 0, b: 0, a: 1 };
  /** All of the table, and what of it is on the screen */
  private all: Grid | null = null;
  private grid: Grid | null = null;
  private bg = '';
  private order: number[] = [];
  /** Cell and its element, in the order of the grid */
  private cells: Array<{ of: GridCell; el: HTMLElement; text: HTMLElement }> = [];
  private readonly at = new WeakMap<Element, GridCell>();
  private heads: Array<{ col: number; th: HTMLElement }> = [];

  constructor(
    readonly key: string,
    private readonly c: ChartController,
    script: { key: string; title: string },
    public sort: Sort | null,
    private readonly sorted: (s: Sort | null) => void,
  ) {
    this.el = h('section', { class: 'out-one', data: { table: key } }, this.caption, h('div', { class: 'out-scroll' }, this.table), this.more);
    menuTarget(this.el, (p) => {
      const td = p.el.closest('td, th');
      const cell = td ? this.at.get(td) : undefined;
      const sorts = cell && cell.colSpan === 1 && this.grid?.sortable && this.grid.numeric[cell.col];
      const data: CellData = { shown: this, col: sorts ? cell.col : null, text: cell?.text ?? '', el: td?.querySelector('.out-text') ?? this.table };
      return { target: 'script.output', chart: this.c, ids: [script.key], data, title: script.title };
    });
    tapForTips(this.table);
  }

  texts = (): string[][] => (this.all ? textsOf(this.all, this.order) : []);

  setSort(s: Sort | null): void {
    this.sort = s;
    this.sorted(s);
    this.draw();
  }

  setCaption(text: string): void {
    this.caption.hidden = text === '';
    setText(this.caption, text);
  }

  /** Has the user marked some of its text? What is marked must not change under them. */
  get marked(): boolean {
    const s = document.getSelection();
    return s !== null && !s.isCollapsed && s.rangeCount > 0 && s.getRangeAt(0).intersectsNode(this.table);
  }

  update(t: TableObject, panel: Rgba): void {
    if (t === this.of && toCss(panel) === toCss(this.panel)) return;
    if (t !== this.of) this.all = gridOf(t);
    this.of = t;
    this.panel = panel;
    this.draw();
  }

  /** New values go into the cells that are there, in whatever order the rows are. */
  private draw(): void {
    const { all, of, panel } = this;
    if (!all || !of) return;
    this.order = orderOf(all, this.sort);
    const grid = shownOf(all, this.order);
    const was = this.grid;
    const bg = `${of.bg}|${toCss(panel)}`;
    this.grid = grid;
    if (!was || bg !== this.bg || !sameGrid(was, grid)) {
      this.bg = bg;
      this.build(grid, of.bg, panel);
    } else {
      const next = [...grid.titles, grid.heads ?? [], ...grid.body].flat();
      this.cells.forEach((c, i) => {
        const same = sameCell(c.of, next[i]);
        c.of = next[i];
        this.at.set(c.el, next[i]);
        if (!same) this.fill(c.el, c.text, next[i], of.bg, panel);
      });
    }
    for (const { col, th } of this.heads) {
      const dir = this.sort?.col === col ? this.sort.dir : null;
      th.classList.toggle('sorted', dir !== null);
      th.classList.toggle('asc', dir === 'asc');
      if (dir) th.setAttribute('aria-sort', dir === 'asc' ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    }
    this.more.hidden = grid.cols === all.cols && grid.body.length === all.body.length;
    if (!this.more.hidden) setText(this.more, t('output.cut', { cols: grid.cols, allCols: all.cols, rows: grid.body.length, allRows: all.body.length }));
  }

  private build(g: Grid, bg: string | undefined, panel: Rgba): void {
    this.cells = [];
    this.heads = [];
    const row = (r: GridCell[], tag: 'td' | 'th'): HTMLTableRowElement =>
      h('tr', null, r.map((c) => {
        const text = h('span', { class: 'out-text' });
        const sorts = tag === 'th' && g.sortable && g.numeric[c.col];
        const el = h(tag, { colSpan: c.colSpan, rowSpan: c.rowSpan, class: g.numeric[c.col] && c.colSpan === 1 ? 'num' : '' }, sorts ? this.sorter(c.col, text) : text);
        if (tag === 'th') {
          el.setAttribute('scope', 'col');
          if (sorts) this.heads.push({ col: c.col, th: el });
        }
        this.fill(el, text, c, bg, panel);
        this.cells.push({ of: c, el, text });
        this.at.set(el, c);
        return el;
      }));
    const head = h('thead', null, g.titles.map((r) => row(r, 'td')), g.heads ? row(g.heads, 'th') : null);
    const body = h('tbody', null, g.body.map((r) => row(r, 'td')));
    if (g.body.length === 0 && !g.heads) body.append(h('tr', null, h('td', { class: 'out-none' }, t('output.empty'))));
    this.table.style.background = bg ?? '';
    this.table.replaceChildren(head, body);
  }

  private sorter(col: number, text: HTMLElement): HTMLElement {
    const next = (): Sort | null => (this.sort?.col !== col ? { col, dir: 'desc' } : this.sort.dir === 'desc' ? { col, dir: 'asc' } : null);
    return h('button', { type: 'button', class: 'th-btn', on: { click: () => this.setSort(next()) } }, text, icon('chevron-down', 'th-arrow'));
  }

  private fill(el: HTMLElement, text: HTMLElement, c: GridCell, bg: string | undefined, panel: Rgba): void {
    const { cell } = c;
    setText(text, c.text);
    const { style } = el;
    style.background = cell?.bg ?? '';
    style.color = readable(cell?.tc, [bg, cell?.bg], panel);
    style.textAlign = cell?.hAlign ?? '';
    style.fontWeight = cell?.bold ? '700' : '';
    style.fontStyle = cell?.italic ? 'italic' : '';
    style.fontFamily = cell?.mono ? 'var(--mono)' : '';
    if (cell?.tooltip) setTip(el, cell.tooltip);
    else delete el.dataset.tip;
  }
}
