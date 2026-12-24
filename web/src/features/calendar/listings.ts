import { formatPrice, formatVolume, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { openMenu } from '../../ui/menu';
import { getListings, type Listing } from './api';
import { companyHead, companyRow, Feed } from './company-row';
import { ageOf, counted, dayHead, groupBy, isoToday, isSilent, none, nowSec, pill, redraw, resetPill, trouble, type Frame, type Sheet } from './parts';
import { view, zoneNow } from './state';
import { dateAt, dateText, dayText, monthText } from './week';

const COLUMNS = ['issue', 'raised', 'first', 'price', 'since', 'exchange'] as const;
const CLS = 'co-row listing';
const SORTS = ['date', 'first', 'since', 'raised'] as const;
type Sort = (typeof SORTS)[number];

/** Percent between the price a share was sold at and another; null when one is missing. */
export const changeSince = (issue: number | undefined, price: number | undefined): number | null => (issue && price ? (price / issue - 1) * 100 : null);
/** A company that is there to buy another one, and its units: most of the listings of a month, and of no use to most. */
export const isShell = (x: Listing): boolean => x.shell === true || x.kind === 'unit';

/** The largest first; what has no such figure goes last. By the day they stay as they come. */
export function ranked(list: readonly Listing[], by: Sort, priceOf: (x: Listing) => number | undefined): Listing[] {
  if (by === 'date') return [...list];
  const value = (x: Listing): number => (by === 'first' ? x.first : by === 'since' ? changeSince(x.price, priceOf(x)) : x.price && x.shares && x.price * x.shares) ?? -Infinity;
  return [...list].sort((a, b) => (value(a) === value(b) ? 0 : value(b) - value(a)));
}

const percent = (v: number | null | undefined): string => (v === null || v === undefined ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`);
const colour = (v: number | null | undefined): string => (!v ? '' : v > 0 ? 'up' : 'down');
const monthOf = (date: string, n = 0): string => {
  const [y, m] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
};
const lastOf = (month: string): string => new Date(Date.parse(`${monthOf(month, 1)}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Shares that are new at an exchange, a month at a time. */
export function createListings(f: Frame): Sheet {
  const kept = (f.kept ?? {}) as { month?: string; query?: string; sort?: Sort };
  let month = kept.month ?? monthOf(isoToday());
  let query = kept.query ?? '';
  let sort: Sort = kept.sort ?? 'date';
  const el = h('div', { class: 'cal-list', role: 'table' });
  const feed = new Feed((signal) => getListings(month, lastOf(month), signal), () => draw());
  const go = (to: string): void => {
    month = monthOf(to);
    feed.clear();
    draw();
    feed.load();
  };
  const name = h('span', { class: 'cal-week' });
  const step = (n: number, tip: string, sign: string, act: string): HTMLButtonElement => h('button', { type: 'button', class: 'icon-btn sm', tip: t(tip), 'aria-label': t(tip), data: { act }, on: { click: () => go(monthOf(month, n)) } }, icon(sign));
  const next = step(1, 'cal.month.next', 'chevron-right', 'next');
  const today = h('button', { type: 'button', class: 'mk-pill', data: { act: 'today' }, on: { click: () => go(isoToday()) } }, t('cal.month.this'));
  const nav = h('div', { class: 'cal-nav' }, step(-1, 'cal.month.prev', 'chevron-left', 'prev'), today, next, name);
  const type = debounce((q: string) => {
    query = q.trim().toLowerCase();
    draw();
  }, 150);
  const search = h('input', { class: 'field mk-search', type: 'search', value: query, placeholder: t('cal.search'), 'aria-label': t('cal.search'), autocomplete: 'off', spellcheck: false, on: { input: () => type(search.value) } });
  const shells = h('button', { type: 'button', class: 'mk-pill', tip: t('cal.shells.tip'), data: { act: 'shells' }, on: { click: () => view.set({ shells: !view.get().shells }) } }, t('cal.shells'));
  const reset = resetPill();
  const order = pill('sort', 'cal.sort', (a) =>
    openMenu(a, SORTS.map((x) => ({ label: `cal.col.${x}`, checked: x === sort, run: () => { sort = x; draw(); } })), { sheet: true, title: t('cal.sort') }),
  );

  const priceOf = (x: Listing): number | undefined => feed.last?.names?.[x.symbol]?.price;
  const nameOf = (x: Listing): string => feed.last?.names?.[x.symbol]?.name ?? x.name;
  const shown = (): Listing[] =>
    ranked((feed.last?.list ?? []).filter((x) => (view.get().shells || !isShell(x)) && (query === '' || [shortSymbol(x.symbol), x.name, nameOf(x)].some((s) => s.toLowerCase().includes(query)))), sort, priceOf);
  const text: Record<(typeof COLUMNS)[number], (x: Listing) => string> = {
    issue: (x) => (x.price === undefined ? '—' : formatPrice(x.price, 2)),
    raised: (x) => (x.price && x.shares ? formatVolume(x.price * x.shares) : '—'),
    first: (x) => percent(x.first),
    price: (x) => {
      const p = priceOf(x);
      return p === undefined ? '—' : formatPrice(p, 2);
    },
    since: (x) => percent(changeSince(x.price, priceOf(x))),
    exchange: (x) => x.exchange ?? '—',
  };
  const row = (x: Listing): HTMLElement =>
    companyRow({
      id: `${x.symbol} ${x.date}`,
      symbol: x.symbol,
      name: nameOf(x),
      cls: CLS,
      lead: [dateText(x.date)],
      tags: [x.kind && h('em', { class: 'cal-guess' }, t(`cal.kind.${x.kind}`)), x.shell && h('em', { class: 'cal-guess', tip: t('cal.shell.tip') }, t('cal.shell'))],
      cells: COLUMNS.map((c) => [c, text[c](x), c === 'first' ? colour(x.first) : c === 'since' ? colour(changeSince(x.price, priceOf(x))) : '']),
      data: { price: priceOf(x), text: [`${t('cal.listed')} ${x.date}`, x.exchange, x.price !== undefined && `${t('cal.col.issue')} ${text.issue(x)}`, x.first !== undefined && `${t('cal.col.first')} ${text.first(x)}`] },
    });

  function draw(): void {
    const all = view.get().shells;
    const now = monthOf(isoToday());
    setText(name, monthText(month));
    today.classList.toggle('on', month === now);
    next.disabled = month >= now;
    shells.classList.toggle('on', all);
    shells.setAttribute('aria-pressed', String(all));
    reset.hidden = !all;
    order.set(sort === 'date' ? '' : t(`cal.col.${sort}`));
    const r = feed.last;
    if (!r) return f.say(feed.failed), f.status.plain(''), redraw(el, [feed.failed === '' && none(t('cal.loading'))]);
    f.say(feed.failed || trouble(r, r.list.length === 0));
    if (isSilent(r, r.list)) return f.status.plain(''), redraw(el, []);
    const list = shown();
    const hidden = all ? 0 : r.list.filter(isShell).length;
    f.status.plain(counted('cal.listings.n', list.length, { time: ageOf(r.asOf) }) + (hidden > 0 ? ` · ${t('cal.shells.hidden', { n: hidden })}` : ''));
    const hint = h('p', { class: 'cal-hint' }, t('cal.listings.hint'));
    if (list.length === 0) return redraw(el, [hint, none(t(r.more && r.list.length === 0 ? 'cal.loading' : 'cal.listings.none'))]);
    redraw(el, [hint, companyHead(CLS, COLUMNS), ...(sort === 'date' ? groupBy(list, (x) => x.date).flatMap(([day, of]) => [dayHead(day, dayText(day), of.length), ...of.map(row)]) : list.map(row))]);
  }

  const off = view.on(draw);
  draw();
  feed.load();
  return {
    el,
    tools: [nav, search, order.el, shells, reset],
    keep: () => ({ month, query, sort }),
    refresh: () => feed.load(),
    show: (at) => go(dateAt(Math.min(at, nowSec()), zoneNow())),
    table: () => ({
      name: `listings-${month.slice(0, 7)}`,
      head: ['date', 'symbol', 'company', ...COLUMNS].map((c) => t(`cal.col.${c}`)),
      rows: shown().map((x) => [x.date, shortSymbol(x.symbol), nameOf(x), ...COLUMNS.map((c) => (c === 'raised' ? (x.price && x.shares ? String(Math.round(x.price * x.shares)) : '') : text[c](x) === '—' ? '' : text[c](x)))]),
    }),
    destroy: () => {
      off();
      type.cancel();
      feed.destroy();
    },
  };
}
