import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import type { Corporate } from '../../panels/details/api';
import { h, isPhone, setText } from '../../ui/dom';
import { symbolLogo } from '../../ui/symbol-logo';
import { toTabs } from '../paper/csv';
import { createGrid, type GridColumn } from '../strategy/grid';
import { money, tone } from '../strategy/format';
import { Feed } from '../watchtable/feed';
import type { Row } from './live';
import { decimal, heldAt, localToday } from './model';
import { exact } from './text';
import type { Portfolio } from './types';
import type { Scene, TabView } from './view';

export interface Coming {
  date: string;
  symbol: string;
  short: boolean;
  what: 'earnings' | 'ex' | 'paid' | 'split';
  /** Nobody has announced the day */
  guessed: boolean;
  /** Expected earnings a share, a dividend a share or a ratio */
  each: string;
  qty: number;
  /** What the dividend comes to in the portfolio's currency, below zero for a short position */
  amount: number | null;
}

/** They have reports or dividends. */
const COMPANY = new Set(['stock', 'fund', 'etf', 'adr']);
const YEAR_MS = 366 * 86_400_000;
const yesterday = (day: string): string => new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);

/** A dividend is paid within that of its ex-date, nearly always. */
const PAID_MS = 60 * 86_400_000;

/** Whose days are asked for: what is held, the largest first, then what was sold so lately that a dividend may still be paid for it */
export function companiesOf(rows: readonly Row[], today: string): string[] {
  const since = new Date(Date.parse(today) - PAID_MS).toISOString().slice(0, 10);
  const mine = rows.filter((x) => COMPANY.has(x.h.kind) && (Number(x.h.qty) > 0 || x.h.last >= since));
  return Array.from(new Set(mine.sort((a, b) => Number(Number(b.h.qty) > 0) - Number(Number(a.h.qty) > 0) || Math.abs(b.value ?? 0) - Math.abs(a.value ?? 0)).map((x) => x.h.symbol)));
}

/** The next report, dividends that are held for or already earned, and splits, by their day. Tax is not taken off: it differs. */
export function comingOf(p: Pick<Portfolio, 'txs'>, rows: readonly Row[], known: (symbol: string) => Corporate | null | undefined, today: string): Coming[] {
  const until = new Date(Date.parse(today) + YEAR_MS).toISOString().slice(0, 10);
  const out: Coming[] = [];
  for (const { h: x } of rows) {
    const list = COMPANY.has(x.kind) ? (known(x.symbol)?.events ?? []) : [];
    const now = Number(x.qty);
    const add = (e: Omit<Coming, 'symbol' | 'short'>): void => void (e.date >= today && e.date <= until && out.push({ symbol: x.symbol, short: x.short, ...e }));
    if (now > 0) {
      const next = list.filter((e) => e.kind === 'earnings' && e.date >= today && e.eps === undefined).sort((a, b) => a.date.localeCompare(b.date))[0];
      if (next) add({ date: next.date, what: 'earnings', guessed: next.expected === true, each: next.forecast === undefined ? '' : String(next.forecast), qty: now, amount: null });
      for (const e of list) if (e.kind === 'split') add({ date: e.date, what: 'split', guessed: false, each: e.ratio ?? '', qty: now, amount: null });
    }
    for (const e of list) {
      if (e.kind !== 'dividend' || !e.amount) continue;
      const over = e.date <= today;
      // Who held when the ex-date began gets it, whatever was sold since. A split in between changes what a share is.
      const qty = over ? heldAt(p, x.symbol, x.short, yesterday(e.date)) : now;
      const turned = list.some((s) => s.kind === 'split' && s.date > e.date && s.date <= today);
      if (!(qty > 0)) continue;
      // The rate is that of the currency the symbol trades in.
      const amount = turned || x.rate === null || (e.currency !== undefined && e.currency !== x.currency) ? null : (x.short ? -1 : 1) * qty * e.amount * x.rate;
      const each = `${Number(e.amount.toFixed(6))} ${e.currency ?? x.currency}`;
      // Without a day of payment the amount stands with the ex-date.
      if (!over || e.date === today) add({ date: e.date, what: 'ex', guessed: e.expected === true, each, qty, amount: e.paid || over ? null : amount });
      if (e.paid) add({ date: e.paid, what: 'paid', guessed: e.expected === true, each, qty, amount });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol) || a.what.localeCompare(b.what));
}

const feed = new Feed();
const what = (x: Coming): string => t(`pf.coming.${x.what}`);
const days = (x: Coming): number => Math.round((Date.parse(x.date) - Date.parse(localToday())) / 86_400_000);
const away = (x: Coming): string => ((n) => (n === 0 ? t('pf.coming.today') : t('pf.coming.days', { n })))(days(x));
const line = (x: Coming): Array<string | number | null> => [x.date, x.symbol, what(x), x.guessed ? t('pf.coming.guessed') : '', x.each, x.short ? -x.qty : x.qty, x.amount];

function columns(currency: string): Array<GridColumn<Coming>> {
  const two = (a: string, b: string): HTMLElement[] => [h('span', null, a), h('small', { class: 'muted' }, b)];
  const name = (x: Coming): HTMLElement => {
    const logo = symbolLogo();
    logo.set(x.symbol, shortSymbol(x.symbol), '');
    return h('span', { class: 'pf-name' }, logo.el, h('span', { class: 'pf-name-text' }, h('b', null, shortSymbol(x.symbol)), h('small', { class: 'muted' }, `${exact(decimal(x.qty))}${x.short ? ` · ${t('pf.side.short')}` : ''}`)));
  };
  return [
    { id: 'date', title: t('pf.col.date'), width: isPhone() ? 96 : 130, cell: (x) => two(`${x.guessed ? '~ ' : ''}${x.date}`, away(x)) },
    { id: 'symbol', title: t('pf.col.symbol'), width: isPhone() ? 100 : 170, cell: name },
    { id: 'what', title: t('pf.col.what'), width: isPhone() ? 100 : 260, cell: (x) => two(what(x), x.each === '' ? '' : t(`pf.coming.${x.what}.each`, { each: x.each })) },
    { id: 'amount', title: t('pf.col.amount'), tip: t('pf.coming.amount.tip', { currency }), width: 84, align: 'right', cell: (x) => (x.amount === null ? '' : h('span', { class: tone(x.amount) }, money(x.amount, true))) },
  ];
}

/** What is ahead of the holdings: reports, ex-dates, dividends that will be paid, splits. */
export function createUpcoming(): TabView {
  let scene: Scene | null = null;
  let list: Coming[] = [];
  let sig = '';
  const note = h('p', { class: 'gr-muted pf-foot' });
  const grid = createGrid<Coming>({
    label: t('pf.tab.upcoming'),
    rowHeight: 44,
    key: (x) => `${x.symbol} ${x.short} ${x.what} ${x.date}`,
    empty: t('pf.coming.none'),
    onSort: () => undefined,
    onRow: (x) => commands.run('symbol.info', { symbol: x.symbol }),
    rowMenu: { target: 'portfolio.holding', title: (x) => `${shortSymbol(x.symbol)} · ${what(x)}`, data: (x) => ({ portfolio: scene?.id, symbol: x.symbol, short: x.short, text: toTabs(line(x)) }) },
  });
  grid.el.classList.add('pf-grid');
  const draw = (s: Scene): void => {
    scene = s;
    const symbols = companiesOf(s.rows, localToday());
    const now = `${isPhone()} ${s.data.currency}`;
    if (now !== sig) {
      sig = now;
      grid.setColumns(columns(s.data.currency));
    }
    // Prices draw this again and again; what is known or under way is not asked for twice.
    feed.want(symbols.map((symbol) => ({ kind: 'events', symbol, arg: '' })));
    list = comingOf(s.data, s.rows, (x) => feed.get('events', x), localToday());
    grid.setRows(list, null);
    const open = symbols.filter((x) => feed.get('events', x) === undefined).length;
    const failed = symbols.filter((x) => feed.get('events', x) === null).map((x) => shortSymbol(x));
    setText(note, [open > 0 && t('pf.coming.reading', { n: open }), failed.length > 0 && t('pf.coming.failed', { names: failed.join(', ') }), t('pf.coming.note')].filter(Boolean).join(' '));
  };
  const off = feed.events.on('changed', () => scene && draw(scene));
  return {
    el: h('div', { class: 'pf-pane' }, grid.el, note),
    draw,
    shown: { title: t('pf.tab.upcoming'), table: () => ({ head: [t('pf.col.date'), t('pf.col.symbol'), t('pf.col.what'), '', t('pf.col.each'), t('pf.col.quantity'), t('pf.col.amount')], rows: list.map(line) }) },
    destroy: () => {
      off();
      feed.want([]);
      grid.destroy();
    },
  };
}
