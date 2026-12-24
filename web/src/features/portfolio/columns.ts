import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { h, isPhone, type Child } from '../../ui/dom';
import { symbolLogo } from '../../ui/symbol-logo';
import { money, tone } from '../strategy/format';
import type { Row } from './live';
import type { Sum } from './sums';
import { exact, part, priceText } from './text';

/** A column of the holdings: what it says of one, and of several together */
export interface Column {
  id: string;
  title: string;
  tip?: string;
  width: number;
  align?: 'right';
  value(x: Row): string | number | null;
  cell(x: Row): Child;
  sum?(s: Sum, rows: readonly Row[]): Child;
}

export const isOpen = (x: Row): boolean => Number(x.h.qty) > 0;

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

const num = (id: string, width: number, value: Column['value'], cell: Column['cell'], sum?: Column['sum'], tip?: string): Column => ({ id, title: t(`pf.col.${id}`), tip, width, align: 'right', value, cell, sum });
const gain = (v: number | null, p: number | null | undefined): HTMLElement[] => two(money(v, true), p === undefined ? '' : part(p), tone(v));

export const nameColumn = (): Column => ({ id: 'symbol', title: t('pf.col.symbol'), width: isPhone() ? 150 : 160, value: (x) => shortSymbol(x.h.symbol), cell: nameCell });
export const valueColumn = (cur: string): Column => num('value', 100, (x) => x.value, (x) => two(money(x.value), part(x.share, false)), (s) => two(money(s.value), part(s.share, false)), t('pf.tip.value', { currency: cur }));

/** What the position is worth and has earned */
export function positionColumns(cur: string): Column[] {
  const value = valueColumn(cur);
  const day = num('day', 90, (x) => x.day, (x) => gain(x.day, x.dayPart), (s) => gain(s.day, s.dayPart));
  const open = num('open', isPhone() ? 100 : 95, (x) => x.open, (x) => gain(x.open, x.openPart), (s) => gain(s.open, s.openPart), t('pf.head.open.tip'));
  const total = num('total', isPhone() ? 100 : 95, (x) => x.total, (x) => gain(x.total, x.totalPart), (s) => gain(s.total, s.totalPart), t('pf.tip.total'));
  const yearly = num('yearly', isPhone() ? 80 : 75, (x) => x.h.yearly, (x) => h('span', { class: tone(x.h.yearly) }, part(x.h.yearly)), undefined, t('pf.tip.yearly'));
  const one = (v: number): HTMLElement => h('span', { class: tone(v) }, money(v, true));
  const realised = num('realised', isPhone() ? 100 : 80, (x) => x.realised, (x) => one(x.realised), (s) => one(s.realised), t('pf.head.realised.tip'));
  const income = num('income', 80, (x) => x.income, (x) => one(x.income), (s) => one(s.income), t('pf.head.income.tip'));
  if (isPhone()) return [nameColumn(), value, open, day, realised, total, yearly];
  return [
    nameColumn(),
    num('quantity', 75, (x) => Number(x.h.qty), (x) => exact(x.h.qty)),
    num('average', 85, (x) => (isOpen(x) ? x.h.average : null), (x) => (isOpen(x) ? priceText(x.h.average) : '—'), undefined, t('pf.tip.average')),
    num('last', 80, (x) => x.price, priceCell),
    { id: 'currency', title: t('pf.col.currency'), width: 65, value: (x) => x.h.currency, cell: (x) => x.h.currency },
    value,
    day,
    open,
    realised,
    income,
    total,
    yearly,
  ];
}
