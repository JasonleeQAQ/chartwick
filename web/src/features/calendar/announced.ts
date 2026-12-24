import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { formatDate } from '../../core/time';
import { h } from '../../ui/dom';
import { getAnnounced, type AnnouncedReply, type AnnouncedSplit } from './api';
import { companyHead, companyRow, Feed } from './company-row';
import { ageOf, counted, dayHead, groupBy, isoToday, isSilent, none, trouble, type Frame } from './parts';
import { zoneNow } from './state';
import { dateText, dayText } from './week';

/** Those still to come with the next first, then those that were with the newest first */
export function inOrder(list: readonly AnnouncedSplit[], today: string): AnnouncedSplit[] {
  const by = (sign: number) => (a: AnnouncedSplit, b: AnnouncedSplit): number => (a.date === b.date ? (a.symbol < b.symbol ? -1 : 1) : a.date < b.date ? -sign : sign);
  return [...list.filter((x) => x.date >= today).sort(by(1)), ...list.filter((x) => x.date < today).sort(by(-1))];
}

export interface AnnouncedPart {
  feed: Feed<AnnouncedReply>;
  draw(f: Frame, own: ReadonlySet<string> | null): Array<Node | false>;
  rows(own: ReadonlySet<string> | null): AnnouncedSplit[];
}

const COLUMNS = ['ratio', 'becomes', 'price', 'bulletin'] as const;
const CLS = 'co-row announced';

/** Splits an exchange has announced: all of them, or those of some symbols. */
export function announcedPart(changed: () => void): AnnouncedPart {
  const feed = new Feed(getAnnounced, changed);
  const nameOf = (x: AnnouncedSplit): string => feed.last?.names?.[x.symbol]?.name ?? x.name;
  const priceOf = (x: AnnouncedSplit): number | undefined => feed.last?.names?.[x.symbol]?.price;
  const rows = (own: ReadonlySet<string> | null): AnnouncedSplit[] => inOrder((feed.last?.list ?? []).filter((x) => !own || own.has(x.symbol) || (x.to !== undefined && own.has(x.to))), isoToday());
  const row = (x: AnnouncedSplit, today: string): HTMLElement =>
    companyRow({
      id: `split ${x.symbol} ${x.date}`,
      symbol: x.symbol,
      name: nameOf(x),
      cls: `${CLS}${x.date < today ? ' past' : ''}`,
      lead: [dateText(x.date, Number(today.slice(0, 4)))],
      cells: [
        ['ratio', x.ratio ?? '—'],
        ['becomes', x.to ? shortSymbol(x.to) : '—'],
        ['price', priceOf(x)?.toFixed(2) ?? '—'],
        ['bulletin', h('a', { href: x.link, target: '_blank', rel: 'noopener noreferrer', on: { click: (ev) => ev.stopPropagation() } }, x.notice)],
      ],
      data: { price: priceOf(x), link: x.link, next: x.date > today ? { date: x.date, what: 'split' } : undefined, text: [x.date, x.ratio && `${t('cal.col.ratio')} ${x.ratio}`, x.to && `${t('cal.col.becomes')} ${shortSymbol(x.to)}`] },
    });
  return {
    feed,
    rows,
    draw(f, own) {
      const r = feed.last;
      if (!r) return f.say(feed.failed), f.status.plain(''), [feed.failed === '' && none(t('cal.loading'))];
      f.say(feed.failed || trouble(r, r.list.length === 0));
      if (isSilent(r, r.list)) return f.status.plain(''), [];
      const list = rows(own);
      const today = isoToday();
      f.status.plain(counted('cal.announced', list.length, { time: ageOf(r.asOf) }) + (r.more ? ` · ${t('cal.reading')}` : ''));
      const hint = h('p', { class: 'cal-hint' }, t('cal.announced.hint', { date: r.since ? formatDate(r.since, { zone: zoneNow() }) : '—' }));
      if (list.length === 0) return [hint, none(r.more ? t('cal.loading') : t(own && r.list.length > 0 ? 'cal.announced.none.list' : 'cal.announced.none'))];
      return [hint, companyHead(CLS, COLUMNS), ...groupBy(list, (x) => x.date).flatMap(([day, of]) => [dayHead(day, dayText(day, Number(today.slice(0, 4))), of.length), ...of.map((x) => row(x, today))])];
    },
  };
}
