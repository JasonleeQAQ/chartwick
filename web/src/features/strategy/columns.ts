import { t } from '../../core/i18n';
import { h, type Child } from '../../ui/dom';
import { count, money, percent, plain, tone } from './format';
import type { GridColumn } from './grid';
import type { Trade, TradeValue } from './trades';

export interface TradeColumn extends Omit<GridColumn<Trade>, 'title' | 'cell'> {
  id: string;
  value: TradeValue;
  cell(x: Trade, time: (sec: number) => string): Child;
}

/** An amount with its percentage below */
const both = (v: number | null, pct: number | null, signed: boolean, cls = ''): Child => [
  h('span', { class: cls || (signed ? tone(v) : '') }, money(v, signed)),
  h('small', { class: cls || (signed ? tone(pct) : '') }, percent(pct, signed)),
];

/** The columns of the list; each trade has its exit above its entry. Titles are strategy.col.<id>. */
export const TRADE_COLUMNS: TradeColumn[] = [
  {
    id: 'no',
    width: 92,
    value: (x) => x.no,
    cell: (x) => [h('span', null, `#${x.no}`), h('small', { class: x.side > 0 ? 'up' : 'down' }, t(x.side > 0 ? 'strategy.long' : 'strategy.short'))],
  },
  {
    id: 'type',
    width: 84,
    sortable: false,
    value: () => null,
    cell: (x) => [h('span', null, x.open ? t('strategy.open.trade') : x.margin ? t('strategy.marginCall') : t('strategy.exit')), h('span', null, t('strategy.entry'))],
  },
  { id: 'time', width: 138, value: (x) => x.entryT, cell: (x, time) => [h('span', null, x.open ? '—' : time(x.exitT)), h('span', null, time(x.entryT))] },
  { id: 'signal', width: 116, value: (x) => x.entrySignal, cell: (x) => [h('span', null, x.open ? '—' : x.exitSignal || '—'), h('span', null, x.entrySignal || '—')] },
  { id: 'price', width: 100, align: 'right', value: (x) => x.entry, cell: (x) => [h('span', null, plain(x.exit)), h('span', null, plain(x.entry))] },
  { id: 'qty', width: 92, align: 'right', value: (x) => x.qty, cell: (x) => [h('span', null, plain(x.qty === null ? null : Number(x.qty.toPrecision(7)))), h('small', null, money(x.qty !== null && x.entry !== null ? x.qty * x.entry : null))] },
  { id: 'pnl', width: 112, align: 'right', value: (x) => x.pnl, cell: (x) => both(x.pnl, x.pct, true) },
  { id: 'cum', width: 118, align: 'right', value: (x) => x.cum, cell: (x) => both(x.cum, x.cumPct, true) },
  { id: 'up', width: 100, align: 'right', value: (x) => x.up, cell: (x) => both(x.up, x.upPct, false) },
  { id: 'down', width: 100, align: 'right', value: (x) => x.down, cell: (x) => both(x.down, x.downPct, false) },
  { id: 'fee', width: 84, align: 'right', value: (x) => x.fee, cell: (x) => money(x.fee) },
  { id: 'bars', width: 70, align: 'right', value: (x) => x.bars, cell: (x) => count(x.bars) },
];

/** The number stays: it is what a row is called by. */
export const HIDEABLE = TRADE_COLUMNS.map((c) => c.id).filter((id) => id !== 'no');
