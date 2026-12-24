import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { h, isPhone, setText } from '../../ui/dom';
import { toTabs } from '../paper/csv';
import { createGrid, type GridColumn } from '../strategy/grid';
import { filter } from './actions';
import { byDay } from './model';
import { exact, priceExact, problemText, txText, typeText } from './text';
import type { Problem, Tx } from './types';
import type { Scene, TabView } from './view';

/** What is shown for how much or how many */
const main = (x: Tx): string => (x.type === 'split' ? (x.ratio ?? '') : x.qty ? exact(x.qty) : '');

export function createTransactions(): TabView {
  let scene: Scene | null = null;
  let sort: { column: string; dir: 'asc' | 'desc' } = { column: 'date', dir: 'desc' };
  let problems = new Map<string, Problem>();
  let phone: boolean | null = null;
  const search = h('input', { type: 'search', class: 'field mk-search', placeholder: t('pf.search'), value: filter.text, 'aria-label': t('pf.search'), on: { input: () => ((filter.text = search.value), redraw()) } });
  const count = h('span', { class: 'muted', role: 'status' });
  const mark = (x: Tx): HTMLElement | null => {
    const p = problems.get(x.id);
    return p ? h('span', { class: 'pf-mark', tip: `${problemText(p)} ${t(`pf.counted.${p.counted}`)}`, role: 'img' }, '!') : null;
  };
  const line = (x: Tx): string[] => [x.date, typeText(x.type), x.symbol ?? '', main(x), x.price ?? '', x.amount ?? '', x.fee ?? '', x.currency ?? '', x.note ?? ''];
  const columns = (): Array<GridColumn<Tx>> => {
    const right = (id: string, width: number, cell: (x: Tx) => string): GridColumn<Tx> => ({ id, title: t(`pf.col.${id}`), width, align: 'right', sortable: false, cell });
    const what: GridColumn<Tx> = { id: 'symbol', title: t('pf.col.symbol'), width: isPhone() ? 130 : 120, sortable: true, cell: (x) => (x.symbol ? shortSymbol(x.symbol) : '—') };
    if (isPhone()) {
      return [
        { id: 'date', title: t('pf.col.date'), width: 100, sortable: true, cell: (x) => [h('span', null, x.date), h('small', { class: `pf-type ${x.type}` }, typeText(x.type), mark(x))] },
        { ...what, cell: (x) => [h('span', null, x.symbol ? shortSymbol(x.symbol) : '—'), h('small', { class: 'muted' }, x.note ?? '')] },
        { ...right('quantity', 130, () => ''), cell: (x) => [h('span', null, main(x) || priceExact(x.amount)), h('small', { class: 'muted' }, x.price ? `× ${priceExact(x.price)}` : (x.currency ?? ''))] },
      ];
    }
    return [
      { id: 'date', title: t('pf.col.date'), width: 100, sortable: true, cell: (x) => x.date },
      { id: 'type', title: t('pf.col.type'), width: 120, sortable: true, cell: (x) => h('span', { class: `pf-type ${x.type}` }, typeText(x.type), mark(x)) },
      what,
      right('quantity', 110, (x) => main(x) || '—'),
      right('price', 110, (x) => priceExact(x.price)),
      right('amount', 110, (x) => priceExact(x.amount)),
      right('fee', 80, (x) => priceExact(x.fee)),
      { id: 'currency', title: t('pf.col.currency'), width: 80, sortable: false, cell: (x) => x.currency ?? scene?.report?.holdings.find((y) => y.symbol === x.symbol)?.currency ?? (x.symbol ? '—' : (scene?.data.currency ?? '')) },
      right('rate', 90, (x) => exact(x.rate)),
      { id: 'note', title: t('pf.col.note'), width: 160, sortable: false, cell: (x) => h('span', { class: 'pf-cut', tip: x.note }, x.note ?? '') },
    ];
  };
  const grid = createGrid<Tx>({
    label: t('pf.tab.transactions'),
    rowHeight: isPhone() ? 48 : 34,
    key: (x) => x.id,
    empty: t('pf.txs.none'),
    onSort: (column) => {
      sort = { column, dir: sort.column === column && sort.dir === 'asc' ? 'desc' : sort.column === column ? 'asc' : column === 'date' ? 'desc' : 'asc' };
      redraw();
    },
    onRow: (x) => commands.run('portfolio.tx.edit', { portfolio: scene?.id, tx: x.id }),
    rowMenu: { target: 'portfolio.tx', title: (x) => `${x.date} ${txText(x)}`, data: (x) => ({ portfolio: scene?.id, tx: x.id, text: toTabs(line(x)) }) },
  });
  grid.el.classList.add('pf-grid');

  const seen = (): Tx[] => {
    const words = filter.text.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = (scene?.data.txs ?? []).filter((x) => {
      if (words.length === 0) return true;
      const text = `${line(x).join(' ')} ${x.symbol ? shortSymbol(x.symbol) : ''}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    const name = (x: Tx): string => (sort.column === 'type' ? typeText(x.type) : (x.symbol ?? ''));
    const sign = sort.dir === 'asc' ? 1 : -1;
    return list.sort((a, b) => (sort.column === 'date' ? 0 : sign * name(a).localeCompare(name(b))) || (sort.column === 'date' ? sign : -1) * byDay(a, b));
  };
  const redraw = (): void => {
    if (!scene) return;
    if (phone !== isPhone()) {
      phone = isPhone();
      grid.setColumns(columns());
    }
    const list = seen();
    grid.setRows(list, sort);
    const all = scene.data.txs.length;
    setText(count, list.length === all ? t('pf.txs.n', { n: all }) : t('pf.txs.of', { n: list.length, all }));
  };
  filter.hear = (text) => {
    search.value = text;
    redraw();
  };
  return {
    el: h('div', { class: 'pf-pane' }, h('div', { class: 'mk-bar pf-bar' }, search, count), grid.el),
    draw(s) {
      if (scene && scene.id !== s.id) filter.set('');
      scene = s;
      problems = new Map((s.report?.problems ?? []).map((p) => [p.tx, p]));
      redraw();
    },
    shown: { title: t('pf.tab.transactions'), table: () => ({ head: ['date', 'type', 'symbol', 'quantity', 'price', 'amount', 'fee', 'currency', 'note'].map((c) => t(`pf.col.${c}`)), rows: seen().map(line) }) },
    destroy: () => {
      filter.hear = null;
      filter.text = '';
      grid.destroy();
    },
  };
}
