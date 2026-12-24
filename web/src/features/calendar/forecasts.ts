import { formatPrice, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { store } from '../../core/store';
import { watchlists } from '../../panels/watchlist/service';
import { h } from '../../ui/dom';
import { openMenu } from '../../ui/menu';
import { getCompanies, getForecasts, type CompaniesReply, type ForecastsReply, type Outlook } from './api';
import { companyHead, companyRow, Feed } from './company-row';
import { perShare } from './figures';
import { ageOf, counted, isoToday, isSilent, none, pill, redraw, trouble, type Frame, type Sheet } from './parts';
import { view } from './state';
import { dateText } from './week';

const COLUMNS = ['price', 'target', 'upside', 'range', 'rating', 'moved', 'report', 'epsForecast'] as const;
const SORTS = ['upside', 'rating', 'symbol'] as const;
type Sort = (typeof SORTS)[number];
const CLS = 'fc-row';

export interface Expected {
  symbol: string;
  name: string;
  price?: number;
  now: Outlook;
  /** The oldest that is kept, when it is another */
  before?: Outlook;
  next?: NonNullable<CompaniesReply['companies'][number]['next']>;
}

/** Percent from the price to what analysts expect on average; null where the two cannot be compared. */
export const upsideOf = (x: Pick<Expected, 'price' | 'now'>): number | null => (x.price && (x.now.currency ?? 'USD') === 'USD' ? (x.now.mean / x.price - 1) * 100 : null);

export const ratingName = (v: number): string => (v >= 4.5 ? 'strongBuy' : v >= 3.5 ? 'buy' : v >= 2.5 ? 'hold' : v >= 1.5 ? 'sell' : 'strongSell');

export function sorted(list: readonly Expected[], by: Sort): Expected[] {
  const value = (x: Expected): number => (by === 'upside' ? upsideOf(x) : by === 'rating' ? x.now.rating : 0) ?? -Infinity;
  return [...list].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    return x === y ? (a.symbol < b.symbol ? -1 : 1) : y - x;
  });
}

const percent = (v: number | null): string => (v === null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);
const colour = (v: number | null): string => (!v ? '' : v > 0 ? 'up' : 'down');

/** The lowest to the highest price expected, with the average and the price of now */
function rangeOf(x: Expected): HTMLElement {
  const { low, mean, high } = x.now;
  const from = Math.min(low, x.price ?? low);
  const span = Math.max(high, x.price ?? high) - from || 1;
  const at = (v: number): string => `${((v - from) / span) * 100}%`;
  const bar = h('i', { class: 'fc-span' });
  bar.style.left = at(low);
  bar.style.right = `calc(100% - ${at(high)})`;
  const mark = (cls: string, v: number): HTMLElement => {
    const el = h('i', { class: cls });
    el.style.left = at(v);
    return el;
  };
  return h(
    'span',
    { class: 'fc-range', role: 'img', tip: t('cal.range.tip'), 'aria-label': t('cal.range.text', { low: formatPrice(low, 2), mean: formatPrice(mean, 2), high: formatPrice(high, 2) }) },
    h('span', null, formatPrice(low, 0)),
    h('span', { class: 'fc-line' }, bar, mark('fc-mean', mean), x.price !== undefined && mark('fc-now', x.price)),
    h('span', null, formatPrice(high, 0)),
  );
}

/** What analysts expect of the companies in the watchlists. */
export function createForecasts(f: Frame): Sheet {
  let sort: Sort = SORTS.find((x) => x === f.kept) ?? 'upside';
  const el = h('div', { class: 'cal-list', role: 'table' });
  const listNow = (): string => (watchlists.all().some((w) => w.id === view.get().list) ? view.get().list : '');
  let asked = listNow();
  const feed = new Feed<ForecastsReply>((signal) => getForecasts(asked, signal), () => draw());
  const dates = new Feed<CompaniesReply>((signal) => getCompanies(asked, signal), () => draw());
  const lists = pill('list', 'cal.list', (a) =>
    openMenu(a, [{ label: 'cal.list.all', checked: view.get().list === '', run: () => view.set({ list: '' }) }, 'separator', ...watchlists.all().map((w) => ({ label: w.name || 'watch.unnamed', checked: view.get().list === w.id, run: () => view.set({ list: w.id }) }))], { sheet: true, title: t('cal.list') }),
  );
  const order = pill('sort', 'cal.sort', (a) =>
    openMenu(a, SORTS.map((x) => ({ label: `cal.col.${x}`, checked: x === sort, run: () => { sort = x; draw(); } })), { sheet: true, title: t('cal.sort') }),
  );

  const shown = (): Expected[] => {
    const today = isoToday();
    const next = new Map((dates.last?.companies ?? []).map((c) => [c.symbol, c.next && c.next.date >= today ? c.next : undefined]));
    return sorted(
      (feed.last?.list ?? []).map((x) => {
        const of = feed.last?.names?.[x.symbol];
        return { symbol: x.symbol, name: of?.name ?? '', price: of?.price, now: x.points[x.points.length - 1], before: x.points.length > 1 ? x.points[0] : undefined, next: next.get(x.symbol) };
      }),
      sort,
    );
  };
  const target = (v: Outlook, n = v.mean): string => `${formatPrice(n, 2)}${v.currency && v.currency !== 'USD' ? ` ${v.currency}` : ''}`;
  const moved = (x: Expected): number | null => (x.before ? (x.now.mean / x.before.mean - 1) * 100 : null);
  const rating = (x: Expected): string => (x.now.rating ? `${t(`cal.rating.${ratingName(x.now.rating)}`)} ${x.now.rating.toFixed(1)}` : '—');
  const report = (x: Expected): string => (x.next ? `${dateText(x.next.date)}${x.next.guessed ? ` (${t('cal.guessed')})` : ''}` : '—');
  const eps = (x: Expected): string => (x.next?.forecast === undefined ? '—' : perShare(x.next.forecast));
  const row = (x: Expected): HTMLElement =>
    companyRow({
      id: `forecast ${x.symbol}`,
      symbol: x.symbol,
      name: x.name,
      cls: CLS,
      cells: [
        ['price', x.price === undefined ? '—' : formatPrice(x.price, 2)],
        ['target', target(x.now)],
        ['upside', percent(upsideOf(x)), colour(upsideOf(x))],
        ['range', rangeOf(x)],
        ['rating', h('span', { tip: t('cal.rating.tip') }, rating(x))],
        ['moved', x.before ? h('span', { tip: t('cal.moved.tip', { price: target(x.before), date: dateText(x.before.date) }) }, percent(moved(x))) : '—', colour(moved(x))],
        ['report', report(x)],
        ['epsForecast', eps(x)],
      ],
      data: {
        price: x.price,
        target: x.now.mean,
        next: x.next && x.next.date > isoToday() ? { date: x.next.date, what: 'report' } : undefined,
        text: [`${t('cal.col.target')} ${target(x.now)} (${target(x.now, x.now.low)} – ${target(x.now, x.now.high)})`, x.now.rating !== undefined && `${t('cal.col.rating')} ${rating(x)}`, x.now.date],
      },
    });

  function draw(): void {
    lists.set(listNow() ? t(watchlists.get(listNow())?.name || 'watch.unnamed') : '');
    order.set(t(`cal.col.${sort}`));
    const r = feed.last;
    if (!r) return f.say(feed.failed), f.status.plain(''), redraw(el, [feed.failed === '' && none(t('cal.loading'))]);
    f.say(feed.failed || trouble(r, r.list.length === 0));
    if (r.total === 0) return f.status.plain(''), redraw(el, [none(t('cal.companies.none'))]);
    if (isSilent(r, r.list)) return f.status.plain(''), redraw(el, []);
    const { left = 0 } = r;
    f.status.plain(left > 0 ? t('cal.companies.left', { done: r.total - left, n: r.total }) : counted('cal.forecasts.n', r.list.length, { time: ageOf(r.asOf) }));
    if (r.list.length === 0) return redraw(el, [none(t(left > 0 ? 'cal.loading' : 'cal.forecasts.none'))]);
    redraw(el, [h('p', { class: 'cal-hint' }, t('cal.forecasts.hint')), companyHead(CLS, COLUMNS, false), ...shown().map(row)]);
  }

  const load = (): void => {
    feed.load();
    dates.load();
  };
  const off = [
    view.on(() => {
      if (listNow() === asked) return;
      asked = listNow();
      feed.clear();
      dates.clear();
      draw();
      load();
    }),
    store.subscribe((s) => s.watchlists, () => { feed.soon(500); dates.soon(700); }),
  ];
  draw();
  load();
  return {
    el,
    tools: [lists.el, order.el],
    keep: () => sort,
    refresh: load,
    table: () => ({
      name: `forecasts-${isoToday()}`,
      head: ['symbol', 'company', 'price', 'low', 'target', 'high', 'upside', 'rating', 'asOf', 'report', 'epsForecast'].map((c) => t(`cal.col.${c}`)),
      rows: shown().map((x) => [shortSymbol(x.symbol), x.name, x.price === undefined ? '' : formatPrice(x.price, 2), ...[x.now.low, x.now.mean, x.now.high].map((v) => target(x.now, v)), percent(upsideOf(x)).replace('—', ''), x.now.rating?.toFixed(2) ?? '', x.now.date, x.next?.date ?? '', x.next?.forecast === undefined ? '' : perShare(x.next.forecast)]),
    }),
    destroy: () => {
      off.forEach((x) => x());
      feed.destroy();
      dates.destroy();
    },
  };
}
