import type { ChartEvent, EventBatch } from '../../chart/events/source';
import { getLang, t } from '../../core/i18n';
import { formatClock, formatDate } from '../../core/time';
import { getSymbolInfo, request } from '../../net/api';
import type { Headline, Known } from '../../panels/details/api';
import { webPage } from '../../panels/details/news';
import { getEconomic, type EconomicEvent } from './api';
import { countryName, figureName, valueText } from './figures';
import { zoneNow } from './state';
import { dateText } from './week';

const DAY = 86_400;
const BACK = 95;
const AHEAD = 28;
/** Lines in one popup */
const MOST = 12;

const LOOK = { economic: { letter: 'M', color: '#00897b' }, news: { letter: 'N', color: '#546e7a' } } as const;

const OF_MONEY: Record<string, string> = { USD: 'US', EUR: 'EU', JPY: 'JP', GBP: 'GB', CNY: 'CN', CNH: 'CN', HKD: 'CN', CAD: 'CA', AUD: 'AU', NZD: 'NZ', CHF: 'CH', SEK: 'SE', NOK: 'NO', KRW: 'KR', INR: 'IN' };

/** Whose figures move a symbol: both sides of a currency pair, else the country of the money it is traded in. */
export function countriesOf(symbol: string, currency?: string): string[] {
  const code = symbol.slice(symbol.indexOf(':') + 1).toUpperCase();
  const pair = /^([A-Z]{3})([A-Z]{3})$/.exec(code);
  if (pair && OF_MONEY[pair[1]] && OF_MONEY[pair[2]]) return Array.from(new Set([OF_MONEY[pair[1]], OF_MONEY[pair[2]]]));
  return [OF_MONEY[(currency ?? '').toUpperCase()] ?? 'US'];
}

const isoDay = (at: number): string => new Date(at * 1000).toISOString().slice(0, 10);
const values = (e: EconomicEvent): string => [e.actual, e.forecast, e.revised ?? e.previous].map((v) => valueText(v, e.unit) || '—').join(' / ');

/** One mark for figures that stand together */
export function economicMark(list: readonly EconomicEvent[]): ChartEvent {
  const [first] = list;
  const zone = zoneNow();
  const places = new Set(list.map((e) => e.country));
  const times = new Set(list.map((e) => e.at));
  const when = (at: number): string => `${dateText(formatDate(at, { zone }))} ${formatClock(at, { zone })}`;
  const rows: ChartEvent['rows'] = [{ label: times.size === 1 ? when(first.at) : '', text: t('cal.mark.head') }];
  for (const e of list.slice(0, MOST)) {
    const label = [times.size > 1 && when(e.at), places.size > 1 && countryName(e.country), figureName(e)].filter(Boolean).join(' ');
    rows.push({ label, text: values(e) });
  }
  if (list.length > MOST) rows.push({ label: `+${list.length - MOST}`, text: '' });
  return {
    id: `economic:${first.at}`,
    kind: 'economic',
    date: isoDay(first.at),
    at: first.at,
    ...LOOK.economic,
    title: [places.size === 1 && countryName(first.country), list.length === 1 ? figureName(first) : t('cal.mark.many', { n: list.length })].filter(Boolean).join(' · '),
    rows,
    expected: list.every((e) => e.actual === undefined) && first.at > Date.now() / 1000,
    data: list,
  };
}

export async function economic(symbol: string, signal: AbortSignal): Promise<EventBatch> {
  const info = await getSymbolInfo(symbol).catch(() => null);
  const now = Date.now() / 1000;
  const r = await getEconomic(now - BACK * DAY, now + AHEAD * DAY, signal, `&level=3&country=${countriesOf(symbol, info?.currency).join(',')}`);
  const by = new Map<number, EconomicEvent[]>();
  for (const e of r.events) by.set(e.at, [...(by.get(e.at) ?? []), e]);
  return {
    status: r.state === 'unavailable' && r.events.length === 0 ? 'unavailable' : r.events.length > 0 ? 'ok' : 'none',
    events: Array.from(by.values(), economicMark),
    again: r.more ? 5_000 : 600_000,
  };
}

export function newsMark(list: readonly Headline[]): ChartEvent {
  const zone = zoneNow();
  const [first] = list;
  return {
    id: `news:${first.time}:${first.url}`,
    kind: 'news',
    date: isoDay(first.time),
    at: first.time,
    ...LOOK.news,
    title: list.length === 1 ? t('ev.show.news') : t('cal.mark.news', { n: list.length }),
    rows: list.slice(0, MOST).map((n) => ({ label: [`${dateText(formatDate(n.time, { zone }))} ${formatClock(n.time, { zone })}`, n.paper].filter(Boolean).join(' · '), text: n.title, url: webPage(n.url) ?? undefined })),
    note: list.length > MOST ? `+${list.length - MOST}` : first.source,
    data: list,
  };
}

export async function news(symbol: string, signal: AbortSignal): Promise<EventBatch> {
  const got = await request<Known<Headline[]>>(`/api/news?symbol=${encodeURIComponent(symbol)}&lang=${getLang()}`, { signal });
  const list = (got.data ?? []).filter((n) => n.time > 0);
  return { status: list.length > 0 ? 'ok' : 'none', events: list.map((n) => newsMark([n])), again: 600_000 };
}

/** Marks on the same bar as one, the latest line first where it is news. */
export function join(kind: string, events: ChartEvent[]): ChartEvent {
  if (kind === 'news') return newsMark(events.flatMap((e) => e.data as Headline[]).sort((a, b) => b.time - a.time));
  return economicMark(events.flatMap((e) => e.data as EconomicEvent[]).sort((a, b) => a.at - b.at));
}
