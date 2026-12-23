import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { h, isPhone } from '../../ui/dom';
import { symbolLogo } from '../../ui/symbol-logo';
import { toTabs } from '../paper/csv';
import { createGrid, type GridColumn } from '../strategy/grid';
import { money, tone } from '../strategy/format';
import { getLook } from './desk';
import type { Row } from './live';
import { exact, part, priceText } from './text';
import type { Scene, TabView } from './view';

const keyOf = (x: Row): string => `${x.h.symbol}${x.h.short ? ' short' : ''}`;
const isOpen = (x: Row): boolean => Number(x.h.qty) > 0;

interface Column extends GridColumn<Row> {
  value(x: Row): string | number | null;
}

const two = (a: string, b: string, cls = ''): HTMLElement[] => [h('span', { class: cls }, a), h('small', { class: cls || 'muted' }, b)];
const side = (x: Row): string => (x.h.short ? ` · ${t('pf.side.short')}` : '');

function nameCell(x: Row): HTMLElement {
  const logo = symbolLogo();
  logo.set(x.h.symbol, shortSymbol(x.h.symbol), x.h.name);
  return h('span', { class: 'pf-name' }, logo.el, h('span', { class: 'pf-name-text' }, h('b', null, shortSymbol(x.h.symbol)), h('small', { class: 'muted' }, `${isPhone() ? `${exact(x.h.qty)} · ` : ''}${x.h.name}${side(x)}`)));
}

/** Of a price that is none of now the day is named. */
function priceCell(x: Row): HTMLElement {
  const old = !x.live && x.h.priceOn !== '';
  return h('span', { class: x.h.traded && !x.live ? 'pf-stale' : '', tip: old ? t(x.h.traded ? 'pf.price.paid' : 'pf.price.close', { date: x.h.priceOn }) : undefined }, priceText(x.price));
}

function columns(cur: string): Column[] {
  const num = (id: string, width: number, value: (x: Row) => number | null, cell: (x: Row) => HTMLElement | HTMLElement[] | string, tip?: string): Column => ({ id, title: t(`pf.col.${id}`), tip, width, align: 'right', sortable: true, value, cell });
  const gain = (v: number | null, p: number | null | undefined): HTMLElement[] => two(money(v, true), p === undefined ? '' : part(p), tone(v));
  const name: Column = { id: 'symbol', title: t('pf.col.symbol'), width: isPhone() ? 150 : 170, sortable: true, value: (x) => shortSymbol(x.h.symbol), cell: nameCell };
  const value = num('value', isPhone() ? 100 : 105, (x) => x.value, (x) => two(money(x.value), part(x.share, false)), t('pf.tip.value', { currency: cur }));
  if (isPhone()) {
    return [name, value, num('open', 100, (x) => x.open, (x) => gain(x.open, x.openPart)), num('day', 90, (x) => x.day, (x) => gain(x.day, x.dayPart)), num('realised', 100, (x) => x.realised, (x) => gain(x.realised, undefined)), num('total', 100, (x) => x.total, (x) => gain(x.total, x.totalPart))];
  }
  return [
    name,
    num('quantity', 85, (x) => Number(x.h.qty), (x) => exact(x.h.qty)),
    num('average', 85, (x) => (isOpen(x) ? x.h.average : null), (x) => (isOpen(x) ? priceText(x.h.average) : '—'), t('pf.tip.average')),
    num('last', 85, (x) => x.price, priceCell),
    { id: 'currency', title: t('pf.col.currency'), width: 70, sortable: true, value: (x) => x.h.currency, cell: (x) => x.h.currency },
    value,
    num('day', 90, (x) => x.day, (x) => gain(x.day, x.dayPart)),
    num('open', 105, (x) => x.open, (x) => gain(x.open, x.openPart), t('pf.head.open.tip')),
    num('realised', 90, (x) => x.realised, (x) => h('span', { class: tone(x.realised) }, money(x.realised, true)), t('pf.head.realised.tip')),
    num('income', 80, (x) => x.income, (x) => h('span', { class: tone(x.income) }, money(x.income, true)), t('pf.head.income.tip')),
    num('total', 105, (x) => x.total, (x) => gain(x.total, x.totalPart), t('pf.tip.total')),
  ];
}

export function createHoldings(): TabView {
  let scene: Scene | null = null;
  let cols: Column[] = [];
  let sig = '';
  let sort: { column: string; dir: 'asc' | 'desc' } = { column: 'value', dir: 'desc' };
  const grid = createGrid<Row>({
    label: t('pf.tab.holdings'),
    rowHeight: 44,
    key: keyOf,
    empty: t('pf.holdings.none'),
    onSort: (column) => {
      sort = { column, dir: sort.column === column ? (sort.dir === 'asc' ? 'desc' : 'asc') : column === 'symbol' || column === 'currency' ? 'asc' : 'desc' };
      if (scene) draw(scene);
    },
    onRow: (x) => commands.run('symbol.info', { symbol: x.h.symbol }),
    rowMenu: { target: 'portfolio.holding', title: (x) => shortSymbol(x.h.symbol), data: (x) => ({ portfolio: scene?.id, symbol: x.h.symbol, short: x.h.short, text: toTabs(line(x)) }) },
  });
  grid.el.classList.add('pf-grid');
  const closed = h('input', { type: 'checkbox', class: 'check', on: { change: () => commands.run('portfolio.closed') } });
  const closedText = h('span');
  const foot = h('label', { class: 'pf-check pf-foot', hidden: true }, closed, closedText);
  const line = (x: Row): Array<string | number | null> => [x.h.symbol, x.h.name, t(x.h.short ? 'pf.side.short' : 'pf.side.long'), Number(x.h.qty), x.h.currency, x.h.average, x.price, x.value, x.share, x.day, x.open, x.realised, x.income, x.total];
  const seen = (): Row[] => {
    const col = cols.find((c) => c.id === sort.column) ?? cols[0];
    const list = (scene?.rows ?? []).filter((x) => isOpen(x) || getLook().closed);
    const sign = sort.dir === 'asc' ? 1 : -1;
    return list.sort((a, b) => {
      const [x, y] = [col.value(a), col.value(b)];
      if (x === null || y === null) return Number(x === null) - Number(y === null);
      return Number(isOpen(b)) - Number(isOpen(a)) || sign * (typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y));
    });
  };
  const draw = (s: Scene): void => {
    scene = s;
    const now = `${isPhone()} ${s.data.currency}`;
    if (now !== sig) {
      sig = now;
      cols = columns(s.data.currency);
      grid.setColumns(cols);
    }
    grid.setRows(seen(), sort);
    grid.el.classList.toggle('old', s.report === null);
    const n = s.rows.filter((x) => !isOpen(x)).length;
    foot.hidden = n === 0;
    closed.checked = getLook().closed;
    closedText.textContent = t('pf.closed.n', { n });
  };
  return {
    el: h('div', { class: 'pf-pane' }, grid.el, foot),
    draw,
    shown: {
      title: t('pf.tab.holdings'),
      table: () => ({ head: ['symbol', 'name', 'side', 'quantity', 'currency', 'average', 'last', 'value', 'share', 'day', 'open', 'realised', 'income', 'total'].map((c) => t(`pf.col.${c}`)), rows: seen().map(line) }),
    },
    destroy: () => grid.destroy(),
  };
}
