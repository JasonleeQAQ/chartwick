import { getLang, t } from '../../core/i18n';
import { formatClock } from '../../core/time';
import { zoneNow } from '../../features/calendar/state';
import { dateAt, dateText } from '../../features/calendar/week';
import { h } from '../../ui/dom';
import type { Headline } from './api';
import type { Block } from './block';

const FEW = 5;

/** '14:32' of today, 'Dec 21' of before, by the clock below the chart */
export function newsTime(seconds: number, now = Date.now()): string {
  const zone = zoneNow();
  const day = dateAt(seconds, zone);
  return day === dateAt(now / 1000, zone) ? formatClock(seconds, { zone }).slice(0, 5) : dateText(day);
}

/** Only pages of the web: addresses come from outside. */
export const webPage = (url: unknown): string | null => (typeof url === 'string' && /^https?:\/\/[^/]/i.test(url) ? url : null);

/** A link that opens beside the app and does not say where from. Right click gives the app's own menu. */
export const outside = (url: string, cls: string, ...children: Array<Node | string | null>): HTMLAnchorElement =>
  h('a', { class: cls, href: webPage(url) ?? undefined, target: '_blank', rel: 'noopener noreferrer', referrerPolicy: 'no-referrer', draggable: false, 'data-own-menu': '' }, ...children);

export function newsBlock(redraw: () => void): Block {
  /** The symbol whose whole list is open */
  let open = '';
  return {
    id: 'news',
    draw(c) {
      const got = c.get('news', getLang() === 'zh' ? 'zh' : 'en');
      if (got === undefined) return 'wait';
      if (got === null) return 'failed';
      const list = got.data ?? [];
      if (list.length === 0) return null;
      const all = c.large || open === c.symbol;
      const row = (n: Headline): HTMLElement =>
        c.item(
          outside(n.url, 'dt-news', h('span', { class: 'dt-news-title' }, n.title), h('span', { class: 'dt-news-from' }, [newsTime(n.time), n.paper].filter(Boolean).join(' · '))),
          () => ({ label: newsTime(n.time), value: n.title, url: n.url }),
        );
      return {
        body: [
          h('div', { class: 'dt-news-list' }, (all ? list : list.slice(0, FEW)).map(row)),
          list.length > FEW && !c.large &&
            h('button', { type: 'button', class: 'btn sm dt-more', data: { act: 'all-news' }, on: { click: () => { open = all ? '' : c.symbol; redraw(); } } }, t(all ? 'det.news.few' : 'det.news.all', { n: list.length })),
        ],
        source: list[0].source,
        date: newsTime(got.asOf),
      };
    },
  };
}
