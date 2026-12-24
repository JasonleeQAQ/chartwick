import { h, type Child } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { menuTarget } from '../../ui/contextmenu';
import type { MenuContext, MenuTarget } from '../../core/contextmenu';

export interface GridColumn<R> {
  id: string;
  title: string;
  tip?: string;
  /** Pixels; the last column takes what is left */
  width: number;
  align?: 'right';
  sortable?: boolean;
  cell(row: R): Child;
}

export interface Grid<R> {
  el: HTMLElement;
  setColumns(c: ReadonlyArray<GridColumn<R>>): void;
  setRows(rows: readonly R[], sort: { column: string; dir: 'asc' | 'desc' } | null): void;
  /** A line that stays below the others, as for what they come to; null for none */
  setFoot(row: R | null): void;
  /** Marks a row and brings it into view */
  select(key: string | null, reveal?: boolean): void;
  destroy(): void;
}

const EXTRA = 6;

/** A list of any length: only the rows on the screen are in the page. Arrow keys move, Enter opens. */
export function createGrid<R>(o: {
  label: string;
  rowHeight: number;
  key(row: R): string;
  empty: string;
  onSort(column: string): void;
  onRow(row: R): void;
  rowMenu?: { target: MenuTarget | ((row: R) => MenuTarget); title(row: R): string; data?(row: R): unknown };
  headMenu?: { target: MenuTarget; title: string };
  /** A class of its own for a row that is another kind of line */
  rowClass?(row: R): string;
}): Grid<R> {
  let columns: ReadonlyArray<GridColumn<R>> = [];
  let rows: readonly R[] = [];
  let sort: { column: string; dir: 'asc' | 'desc' } | null = null;
  let selected: string | null = null;
  let frame = 0;
  const head = h('div', { class: 'st-grid-head', role: 'row' });
  const body = h('div', { class: 'st-grid-body', role: 'rowgroup' });
  const foot = h('div', { class: 'st-row st-foot', role: 'row' });
  let last: R | null = null;
  const el = h('div', { class: 'st-grid', role: 'grid', tabIndex: 0, 'aria-label': o.label }, head, body);
  el.style.setProperty('--row', `${o.rowHeight}px`);

  const drawHead = (): void => {
    const total = columns.reduce((n, c) => n + c.width, 0);
    el.style.setProperty('--cols', columns.map((c, i) => (i === columns.length - 1 ? `minmax(${c.width}px, 1fr)` : `${c.width}px`)).join(' '));
    el.style.setProperty('--wide', `${total}px`);
    head.replaceChildren(
      ...columns.map((c) => {
        const on = sort?.column === c.id;
        const cell = h(
          'div',
          {
            class: `st-cell ${c.align ?? ''} ${on ? 'sorted' : ''} ${on && sort?.dir === 'asc' ? 'asc' : ''}`,
            role: 'columnheader',
            tip: c.tip,
            data: { column: c.id },
            'aria-sort': on ? (sort?.dir === 'asc' ? 'ascending' : 'descending') : undefined,
          },
          c.sortable === false ? c.title : h('button', { type: 'button', class: 'th-btn', on: { click: () => o.onSort(c.id) } }, c.title, icon('chevron-down', 'th-arrow')),
        );
        const { headMenu } = o;
        if (headMenu) menuTarget(cell, () => ({ target: headMenu.target, ids: [c.id], title: headMenu.title }));
        return cell;
      }),
    );
  };

  const cells = (row: R): HTMLElement[] => columns.map((c) => h('div', { class: `st-cell ${c.align ?? ''}`, role: 'gridcell', data: { column: c.id } }, c.cell(row)));
  const menuOf = (row: R): Pick<MenuContext, 'target' | 'ids' | 'title' | 'data'> | null => {
    const m = o.rowMenu;
    return m ? { target: typeof m.target === 'function' ? m.target(row) : m.target, ids: [o.key(row)], title: m.title(row), data: m.data?.(row) } : null;
  };
  const drawFoot = (): void => {
    if (last === null) return foot.remove();
    foot.replaceChildren(...cells(last));
    if (foot.parentElement !== el) el.append(foot);
  };
  if (o.rowMenu) menuTarget(foot, () => (last === null ? null : menuOf(last)));

  const draw = (): void => {
    frame = 0;
    if (rows.length === 0) {
      body.style.height = '';
      body.replaceChildren(h('div', { class: 'empty' }, o.empty));
      return;
    }
    body.style.height = `${rows.length * o.rowHeight}px`;
    const top = Math.max(0, el.scrollTop);
    const from = Math.max(0, Math.floor(top / o.rowHeight) - EXTRA);
    const to = Math.min(rows.length, Math.ceil((top + el.clientHeight) / o.rowHeight) + EXTRA);
    const out: HTMLElement[] = [];
    for (let i = from; i < to; i++) {
      const row = rows[i];
      const key = o.key(row);
      const r = h(
        'div',
        {
          class: `st-row${key === selected ? ' selected' : ''} ${o.rowClass?.(row) ?? ''}`,
          role: 'row',
          'aria-rowindex': String(i + 2),
          'aria-selected': String(key === selected),
          data: { row: key },
          style: { top: `${i * o.rowHeight}px` },
          on: {
            click: () => {
              select(key, false);
              o.onRow(row);
            },
          },
        },
        cells(row),
      );
      if (o.rowMenu) menuTarget(r, () => menuOf(row));
      out.push(r);
    }
    body.replaceChildren(...out);
  };
  const redraw = (): void => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  const reveal = (i: number): void => {
    const top = i * o.rowHeight;
    const seen = el.clientHeight - head.offsetHeight - foot.offsetHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + o.rowHeight > el.scrollTop + seen) el.scrollTop = top + o.rowHeight - seen;
  };
  const select = (key: string | null, show = true): void => {
    selected = key;
    const i = key === null ? -1 : rows.findIndex((r) => o.key(r) === key);
    if (i >= 0 && show) reveal(i);
    draw();
  };

  // The keyboard's menu key asks the grid itself: it is about the row that is marked.
  if (o.rowMenu) {
    menuTarget(el, (p) => {
      const row = p.origin === 'keyboard' ? rows.find((r) => o.key(r) === selected) : undefined;
      return row ? menuOf(row) : null;
    });
  }
  el.addEventListener('scroll', redraw, { passive: true });
  el.addEventListener('keydown', (ev) => {
    if (ev.target !== el || rows.length === 0) return;
    const at = rows.findIndex((r) => o.key(r) === selected);
    const page = Math.max(1, Math.floor(el.clientHeight / o.rowHeight) - 1);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + page, PageUp: at - page, Home: 0, End: rows.length - 1 }[ev.key];
    if (to !== undefined) select(o.key(rows[Math.max(0, Math.min(rows.length - 1, to))]));
    else if (ev.key === 'Enter' && at >= 0) o.onRow(rows[at]);
    else return;
    ev.preventDefault();
  });
  const size = new ResizeObserver(redraw);
  size.observe(el);

  return {
    el,
    setColumns(c) {
      columns = c;
      drawHead();
      redraw();
    },
    setRows(next, order) {
      rows = next;
      sort = order;
      el.setAttribute('aria-rowcount', String(rows.length + 1));
      drawHead();
      draw();
    },
    setFoot(row) {
      last = row;
      drawFoot();
    },
    select,
    destroy() {
      cancelAnimationFrame(frame);
      size.disconnect();
      el.remove();
    },
  };
}
