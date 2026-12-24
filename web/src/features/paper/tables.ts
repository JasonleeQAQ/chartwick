import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { formatDate, formatLocal } from '../../core/time';
import { h, isPhone, type Child } from '../../ui/dom';
import type { Column } from '../../ui/table';
import { csvTime } from './csv';
import { formatQty, money, orderText, pnlText, priceText, reasonText, signedMoney, signedPercent, tone, typeText } from './format';
import { leverageOf, levelsOf, notional, partnerOf } from './math';
import { paper } from './service';
import type { Fill, JournalEntry, LedgerRow, PaperAccount, PaperOrder, Payout, Position, Trade } from './types';

/** A column that also knows what goes into a CSV file. */
export interface PaperColumn<R> extends Column<R> {
  csv?(row: R): string | number | null;
  /** Not shown until the user asks for it */
  extra?: boolean;
}

export type TableId = 'positions' | 'orders' | 'trades' | 'fills' | 'ledger' | 'payouts' | 'journal';

const num = <R>(id: string, title: string, value: (r: R) => number | null, cell: (r: R) => Child, more: Partial<PaperColumn<R>> = {}): PaperColumn<R> => ({ id, title: `paper.col.${title}`, align: 'right', value, cell, csv: value, ...more });
const text = <R>(id: string, title: string, value: (r: R) => string, more: Partial<PaperColumn<R>> = {}): PaperColumn<R> => ({ id, title: `paper.col.${title}`, value, csv: value, ...more });
const time = <R>(id: string, title: string, value: (r: R) => number | undefined, more: Partial<PaperColumn<R>> = {}): PaperColumn<R> => ({
  id,
  title: `paper.col.${title}`,
  value: (r) => value(r) || null,
  cell: (r) => {
    const v = value(r);
    return v ? formatLocal(v) : '—';
  },
  csv: (r) => csvTime(value(r)),
  ...more,
});

const symbolColumn = <R extends { symbol: string }>(): PaperColumn<R> => text('symbol', 'symbol', (r) => r.symbol, { cell: (r) => h('b', null, shortSymbol(r.symbol)) });
const sideColumn = <R extends { side: string }>(): PaperColumn<R> =>
  text('side', 'side', (r) => t(`paper.${r.side}`), { cell: (r) => h('span', { class: r.side === 'buy' || r.side === 'long' ? 'paper-buy' : 'paper-sell' }, t(`paper.${r.side}`)) });

export function positionColumns(a: () => PaperAccount, actions: (p: Position) => Child): Array<PaperColumn<Position>> {
  const last = (p: Position): number => paper.price(a(), p.symbol) ?? p.avg;
  const facts = (p: Position): ReturnType<typeof a>['facts'][string] => a().facts[p.symbol];
  const profit = (p: Position): number => paper.unrealized(a(), p);
  const exit = (p: Position, kind: 'tp' | 'sl'): Child => {
    const list = levelsOf(a(), p).flatMap((l) => (kind === 'sl' && l.trail ? [t('paper.trailingSl')] : l[kind] ? [priceText(facts(p), l[kind])] : []));
    return list.length ? list.join(', ') : '—';
  };
  const first = (p: Position, kind: 'tp' | 'sl'): number | null => levelsOf(a(), p).find((l) => l[kind])?.[kind] ?? null;
  const list: Array<PaperColumn<Position>> = [
    symbolColumn(),
    text('side', 'side', (p) => t(p.qty > 0 ? 'paper.long' : 'paper.short'), { cell: (p) => h('span', { class: p.qty > 0 ? 'paper-buy' : 'paper-sell' }, t(p.qty > 0 ? 'paper.long' : 'paper.short')) }),
    num('qty', 'qty', (p) => Math.abs(p.qty), (p) => formatQty(p.qty)),
    num('avg', 'avg', (p) => p.avg, (p) => priceText(facts(p), p.avg)),
    num('last', 'last', last, (p) => priceText(facts(p), last(p))),
    num('pnl', 'pnl', profit, (p) => h('span', { class: tone(profit(p)) }, pnlText(a(), facts(p), p.qty, p.avg, last(p)))),
    num('pnlPct', 'pnlPct', (p) => ((last(p) / p.avg - 1) * Math.sign(p.qty) || 0) * 100, (p) => h('span', { class: tone(profit(p)) }, pnlText(a(), facts(p), p.qty, p.avg, last(p), 'percent'))),
    num('tp', 'tp', (p) => first(p, 'tp'), (p) => exit(p, 'tp')),
    num('sl', 'sl', (p) => first(p, 'sl'), (p) => exit(p, 'sl')),
    num('value', 'value', (p) => (facts(p) ? notional(facts(p), p.qty, last(p)) : null), (p) => (facts(p) ? money(notional(facts(p), p.qty, last(p)), a().currency) : '—')),
    num('margin', 'margin', (p) => (facts(p) ? notional(facts(p), p.qty, last(p)) / leverageOf(a(), facts(p).class) : null), (p) => (facts(p) ? money(notional(facts(p), p.qty, last(p)) / leverageOf(a(), facts(p).class), a().currency) : '—')),
    num('leverage', 'leverage', (p) => (facts(p) ? leverageOf(a(), facts(p).class) : null), (p) => (facts(p) ? `${leverageOf(a(), facts(p).class)}:1` : '—'), { extra: true }),
    num('liquidation', 'liquidation', (p) => a().figures.liquidation[p.symbol] || null, (p) => priceText(facts(p), a().figures.liquidation[p.symbol])),
    time('opened', 'opened', (p) => p.openedAt, { extra: true }),
    { id: 'actions', title: '', align: 'right', cell: actions },
  ];
  // A phone shows five of them: what it has brought is what one looks for.
  const early = ['pnl', 'pnlPct'];
  return isPhone() ? [...list.slice(0, 3), ...list.filter((c) => early.includes(c.id)), ...list.slice(3).filter((c) => !early.includes(c.id))] : list;
}

export function orderColumns(a: () => PaperAccount, actions: (o: PaperOrder) => Child): Array<PaperColumn<PaperOrder>> {
  const f = (o: PaperOrder): ReturnType<typeof a>['facts'][string] => a().facts[o.symbol];
  const price = (p: number | undefined): number | null => p || null;
  const exits = (o: PaperOrder, k: 'tp' | 'sl'): string => (o.levels ?? []).flatMap((l) => (k === 'sl' && l.trail ? [t('paper.trailingSl')] : l[k] ? [priceText(f(o), l[k])] : [])).join(', ') || '—';
  return [
    symbolColumn(),
    sideColumn(),
    text('type', 'type', (o) => `${typeText(o)}${partnerOf(a(), o) ? ' · OCO' : ''}`),
    num('qty', 'qty', (o) => o.qty, (o) => formatQty(o.qty)),
    num('limit', 'limit', (o) => price(o.limit), (o) => priceText(f(o), o.limit)),
    num('stop', 'stop', (o) => price(o.stop), (o) => priceText(f(o), o.stop)),
    num('fillPrice', 'fillPrice', (o) => price(o.fillPrice), (o) => priceText(f(o), o.fillPrice)),
    num('tp', 'tp', (o) => price(o.levels?.[0]?.tp), (o) => exits(o, 'tp')),
    num('sl', 'sl', (o) => price(o.levels?.[0]?.sl), (o) => exits(o, 'sl')),
    text('status', 'status', (o) => t(`paper.status.${o.status}`), { cell: (o) => h('span', { class: `paper-status ${o.status}` }, t(`paper.status.${o.status}`)) }),
    text('reason', 'reason', (o) => reasonText(o.reason)),
    text('tif', 'tif', (o) => (o.tif === 'gtd' ? formatLocal(o.expiresAt ?? 0) : t(`paper.tif.${o.tif}`))),
    time('placed', 'placed', (o) => o.createdAt),
    text('oco', 'oco', (o) => ((p) => (p ? orderText(a(), p, false) : ''))(partnerOf(a(), o)), { extra: true }),
    time('done', 'done', (o) => o.doneAt, { extra: true }),
    num('fee', 'fee', (o) => o.fee ?? null, (o) => (o.fee ? money(o.fee, a().currency) : '—'), { extra: true }),
    text('id', 'id', (o) => o.id, { extra: true }),
    { id: 'actions', title: '', align: 'right', cell: actions },
  ];
}

export function tradeColumns(a: () => PaperAccount): Array<PaperColumn<Trade>> {
  const f = (x: Trade): ReturnType<typeof a>['facts'][string] => a().facts[x.symbol];
  return [
    symbolColumn(),
    sideColumn(),
    num('qty', 'qty', (x) => x.qty, (x) => formatQty(x.qty)),
    num('entry', 'entry', (x) => x.entry, (x) => priceText(f(x), x.entry)),
    num('exit', 'exit', (x) => x.exit, (x) => priceText(f(x), x.exit)),
    num('pnl', 'pnl', (x) => x.pnl, (x) => h('span', { class: tone(x.pnl) }, signedMoney(x.pnl, a().currency))),
    num('pnlPct', 'pnlPct', (x) => x.percent, (x) => h('span', { class: tone(x.pnl) }, signedPercent(x.percent))),
    num('fee', 'fee', (x) => x.fee, (x) => money(x.fee, a().currency)),
    text('why', 'reason', (x) => (x.why ? (x.why === 'tp' || x.why === 'sl' ? t(`paper.${x.why}`) : reasonText(x.why)) : '')),
    time('entryTime', 'entryTime', (x) => x.entryTime),
    time('exitTime', 'exitTime', (x) => x.exitTime),
  ];
}

export function fillColumns(a: () => PaperAccount): Array<PaperColumn<Fill>> {
  const f = (x: Fill): ReturnType<typeof a>['facts'][string] => a().facts[x.symbol];
  return [
    time('time', 'time', (x) => x.t),
    symbolColumn(),
    sideColumn(),
    num('qty', 'qty', (x) => x.qty, (x) => formatQty(x.qty)),
    num('price', 'price', (x) => x.price, (x) => priceText(f(x), x.price)),
    num('pnl', 'pnl', (x) => (x.closed ? x.pnl : null), (x) => (x.closed ? h('span', { class: tone(x.pnl) }, signedMoney(x.pnl, a().currency)) : '—')),
    num('fee', 'fee', (x) => x.fee, (x) => money(x.fee, a().currency)),
    text('role', 'type', (x) => (x.role ? t(`paper.${x.role}`) : '')),
    text('source', 'source', (x) => t(`paper.source.${x.source}`)),
    text('id', 'id', (x) => x.orderId, { extra: true }),
  ];
}

export function ledgerColumns(a: () => PaperAccount): Array<PaperColumn<LedgerRow>> {
  const cur = (): string => a().currency;
  return [
    time('time', 'time', (x) => x.t),
    text('kind', 'what', (x) => t(`paper.ledger.${x.kind}`)),
    text('symbol', 'symbol', (x) => x.symbol ?? '', { cell: (x) => (x.symbol ? shortSymbol(x.symbol) : '') }),
    num('amount', 'amount', (x) => x.amount, (x) => h('span', { class: x.kind === 'start' ? '' : tone(x.amount) }, signedMoney(x.amount, cur()))),
    num('before', 'before', (x) => x.before, (x) => money(x.before, cur())),
    num('after', 'after', (x) => x.after, (x) => money(x.after, cur())),
  ];
}

/** The day a midnight begins where the shares are listed: at noon it is that day in London too. */
export const dayText = (midnight: number): string => formatDate(midnight + 43_200, { zone: 'UTC' });
const day = <R>(id: string, title: string, value: (r: R) => number, untold: (r: R) => boolean = () => false): PaperColumn<R> => {
  const date = (r: R): string => dayText(value(r));
  return { id, title: `paper.col.${title}`, value, cell: (r) => (untold(r) ? h('span', { class: 'muted', tip: t('paper.dividend.untold') }, `~ ${date(r)}`) : date(r)), csv: (r) => new Date((value(r) + 43_200) * 1000).toISOString().slice(0, 10) };
};

/** Dividends, those that are booked or those that are to come. */
export function payoutColumns(a: () => Pick<PaperAccount, 'currency'>, coming = false): Array<PaperColumn<Payout>> {
  const cur = (): string => a().currency;
  return [
    ...(coming ? [] : [time<Payout>('time', 'time', (x) => x.t)]),
    symbolColumn(),
    day('ex', 'ex', (x) => x.ex),
    day('pay', 'pay', (x) => x.pay, (x) => Boolean(x.untold)),
    num('qty', 'qty', (x) => x.qty, (x) => `${x.qty < 0 ? '−' : ''}${formatQty(x.qty)}`),
    num('each', 'each', (x) => x.each, (x) => `${Number(x.each.toFixed(6))} ${x.currency}`),
    num('tax', 'tax', (x) => x.tax ?? null, (x) => (x.tax ? money(x.tax, cur()) : '—')),
    num('amount', 'amount', (x) => x.amount, (x) => h('span', { class: tone(x.amount) }, signedMoney(x.amount, cur()))),
  ];
}

export function journalText(a: PaperAccount, e: JournalEntry): string {
  const g = e.args ?? {};
  if (e.kind === 'split') return t('paper.journal.split', { symbol: shortSymbol(String(g.symbol ?? '')), new: String(g.new ?? ''), old: String(g.old ?? '') });
  if (e.kind === 'dividend') {
    const [qty, amount] = [Number(g.qty ?? 0), Number(g.amount ?? 0)];
    return t(qty < 0 ? 'paper.journal.dividendPaid' : 'paper.journal.dividend', { symbol: shortSymbol(String(g.symbol ?? '')), n: formatQty(qty), each: `${Number(Number(g.each ?? 0).toFixed(6))} ${String(g.currency ?? '')}`, amount: signedMoney(amount, a.currency), tax: g.tax ? t('paper.journal.tax', { tax: money(Number(g.tax), a.currency) }) : '' });
  }
  const order = {
    symbol: String(g.symbol ?? ''),
    side: g.side === 'sell' ? 'sell' : 'buy',
    type: g.type as PaperOrder['type'],
    role: g.role as PaperOrder['role'],
    qty: Number(g.qty ?? 0),
    limit: Number(g.limit ?? 0) || undefined,
    stop: Number(g.stop ?? 0) || undefined,
  } as const;
  const f = a.facts[order.symbol];
  const price = Number(g.price ?? 0);
  const parts = [
    g.symbol ? orderText(a, price ? { ...order, type: 'market' } : order) : '',
    price ? `@ ${priceText(f, price)}` : '',
    g.oco ? '· OCO' : '',
    g.pnl ? `(${signedMoney(Number(g.pnl), a.currency)})` : '',
    g.reason ? `· ${reasonText(String(g.reason))}` : '',
  ];
  return t(`paper.journal.${e.kind}`, { text: parts.filter(Boolean).join(' ') });
}

export const journalColumns = (a: () => PaperAccount): Array<PaperColumn<JournalEntry>> => [time('time', 'time', (e) => e.t, { width: '170px' }), text('text', 'text', (e) => journalText(a(), e))];

