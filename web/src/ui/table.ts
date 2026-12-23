import { t } from '../core/i18n';
import { h, type Child } from './dom';
import { icon } from './icons';
import './ui.css';

export interface Column<R> {
  id: string;
  /** Text or i18n key */
  title: string;
  align?: 'left' | 'right';
  width?: string;
  /** What to sort by; without it the column does not sort. */
  value?(row: R): string | number | null;
  /** Cell content; `value` is shown when missing. */
  cell?(row: R): Child;
  className?(row: R): string;
}

export interface TableHandle<R> {
  el: HTMLElement;
  setRows(rows: readonly R[]): void;
  /** Redraws what is new in one row (live prices). */
  updateRow(row: R): void;
  sort(column: string, dir: 'asc' | 'desc'): void;
}

const compare = (a: string | number | null, b: string | number | null): number => {
  if (typeof a === 'string' && typeof b === 'string') return a.localeCompare(b);
  return Number(a) - Number(b);
};

/** A table whose headers sort. Rows without a value always come last. */
export function createTable<R>(o: {
  columns: Array<Column<R>>;
  rows: readonly R[];
  key(row: R): string;
  sort?: { column: string; dir: 'asc' | 'desc' };
  empty?: string;
  onRow?(row: R): void;
  onRowMenu?(row: R, ev: MouseEvent): void;
}): TableHandle<R> {
  let rows = o.rows;
  let sort = o.sort ?? null;
  const body = h('tbody');
  /** Rows stay the same elements while their key is there: one that went away under the pointer would take the click with it. */
  let byKey = new Map<string, { tr: HTMLTableRowElement; row: R }>();
  const heads = new Map<string, HTMLElement>();

  const setSort = (column: string, dir: 'asc' | 'desc'): void => {
    sort = { column, dir };
    render();
  };
  const head = h(
    'tr',
    null,
    o.columns.map((c) => {
      const inner = c.value
        ? h(
            'button',
            {
              type: 'button',
              class: 'th-btn',
              on: {
                click: () => {
                  const same = sort?.column === c.id;
                  setSort(c.id, same ? (sort?.dir === 'asc' ? 'desc' : 'asc') : c.align === 'right' ? 'desc' : 'asc');
                },
              },
            },
            t(c.title),
            icon('chevron-down', 'th-arrow'),
          )
        : t(c.title);
      const th = h('th', { class: c.align ?? 'left', scope: 'col', style: c.width ? { width: c.width } : undefined }, inner);
      heads.set(c.id, th);
      return th;
    }),
  );
  const el = h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, h('thead', null, head), body));

  const cells = (row: R): HTMLElement[] =>
    o.columns.map((c) =>
      h('td', { class: `${c.align ?? 'left'} ${c.className?.(row) ?? ''}` }, c.cell ? c.cell(row) : c.value?.(row)),
    );
  const makeRow = (row: R): { tr: HTMLTableRowElement; row: R } => {
    const tr = h('tr', { class: o.onRow ? 'clickable' : '', data: { key: o.key(row) } }, cells(row));
    const it = { tr, row };
    if (o.onRow) {
      tr.tabIndex = 0;
      tr.addEventListener('click', () => o.onRow?.(it.row));
      tr.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && ev.target === tr) o.onRow?.(it.row);
      });
    }
    if (o.onRowMenu) tr.addEventListener('contextmenu', (ev) => o.onRowMenu?.(it.row, ev));
    return it;
  };
  const patch = (it: { tr: HTMLTableRowElement; row: R }, row: R): void => {
    it.row = row;
    cells(row).forEach((td, i) => {
      const old = it.tr.children[i];
      if (!old.isEqualNode(td)) old.replaceWith(td);
    });
  };
  const render = (): void => {
    const col = sort ? o.columns.find((c) => c.id === sort?.column) : undefined;
    let list = rows;
    if (col?.value && sort) {
      const value = col.value.bind(col);
      const sign = sort.dir === 'asc' ? 1 : -1;
      list = rows
        .map((r) => ({ r, v: value(r) }))
        .sort((a, b) => {
          const noA = a.v === null || Number.isNaN(a.v);
          const noB = b.v === null || Number.isNaN(b.v);
          return noA || noB ? Number(noA) - Number(noB) : sign * compare(a.v, b.v);
        })
        .map((x) => x.r);
    }
    for (const [id, th] of heads) {
      const on = sort?.column === id;
      th.classList.toggle('sorted', on);
      th.classList.toggle('asc', on && sort?.dir === 'asc');
      if (on) th.setAttribute('aria-sort', sort?.dir === 'asc' ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    }
    const next: typeof byKey = new Map();
    for (const r of list) {
      let key = o.key(r);
      // Two entries of a log may be alike.
      while (next.has(key)) key += '\'';
      const it = byKey.get(key);
      if (it) patch(it, r);
      next.set(key, it ?? makeRow(r));
    }
    byKey = next;
    const trs: HTMLTableRowElement[] = Array.from(next.values(), (x) => x.tr);
    if (list.length === 0) {
      trs.push(h('tr', null, h('td', { class: 'empty', colSpan: o.columns.length }, h('div', null, o.empty ?? t('common.none')))));
    }
    // Moving a row takes it out for a moment, so only when the order is another one.
    if (trs.length !== body.children.length || trs.some((tr, i) => body.children[i] !== tr)) body.replaceChildren(...trs);
  };
  render();

  return {
    el,
    setRows: (next) => {
      rows = next;
      render();
    },
    updateRow: (row) => {
      rows = rows.map((r) => (o.key(r) === o.key(row) ? row : r));
      const it = byKey.get(o.key(row));
      if (it) patch(it, row);
    },
    sort: setSort,
  };
}
