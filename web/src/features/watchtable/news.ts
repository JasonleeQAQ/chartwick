import { commands } from '../../core/commands';
import { getLang, t } from '../../core/i18n';
import { h } from '../../ui/dom';
import type { Headline } from '../../panels/details/api';
import { itemMenu } from '../../panels/details/block';
import { newsTime, outside } from '../../panels/details/news';
import { labelOf, watchlists } from '../../panels/watchlist/service';
import { feed } from './feed';
import type { Part } from './view';

/** The source is strict: one list after the other, and no more of them than this. */
export const NEWS_OF = 30;
const MOST = 200;

export interface Merged extends Headline {
  symbols: string[];
}

/** The headlines of several symbols, the newest first; one that is about several is there once. */
export function mergeNews(lists: ReadonlyArray<{ symbol: string; list: readonly Headline[] }>): Merged[] {
  const by = new Map<string, Merged>();
  for (const { symbol, list } of lists) {
    for (const n of list) {
      const known = by.get(n.url);
      if (!known) by.set(n.url, { ...n, symbols: [symbol] });
      else if (!known.symbols.includes(symbol)) known.symbols.push(symbol);
    }
  }
  return Array.from(by.values()).sort((a, b) => b.time - a.time);
}

export function createNews(): Part {
  const list = h('div', { class: 'wt-news', tabIndex: -1 });
  const note = h('div', { class: 'wt-source' });
  let sig = '';
  return {
    el: h('div', { class: 'wt-table' }, list, note),
    draw() {
      const lang = getLang() === 'zh' ? 'zh' : 'en';
      const all = watchlists.active()?.sections.flatMap((s) => s.symbols) ?? [];
      const some = all.slice(0, NEWS_OF);
      const names = new Map(some.map((x) => [x.symbol, labelOf(x)]));
      feed.want(some.map((x) => ({ kind: 'news', symbol: x.symbol, arg: lang })));
      const got = some.map((x) => ({ symbol: x.symbol, reply: feed.get('news', x.symbol, lang) }));
      const news = mergeNews(got.map((x) => ({ symbol: x.symbol, list: x.reply?.data ?? [] }))).slice(0, MOST);
      const off = got.some((x) => x.reply?.off);
      const waiting = got.filter((x) => x.reply === undefined).length;
      const silent = got.filter((x) => x.reply === null).length;
      const from = Array.from(new Set(news.map((n) => n.source))).join(', ');
      note.textContent = off ? '' : [from, t('wt.news.of', { n: some.length - waiting - silent, all: all.length }), silent > 0 && t('wt.news.silent', { n: silent }), all.length > NEWS_OF && t('wt.news.most', { n: NEWS_OF })].filter(Boolean).join(' · ');
      const now = JSON.stringify([news.map((n) => [n.url, n.symbols]), waiting > 0, off, lang]);
      if (now === sig) return;
      sig = now;
      const values = () => news.map((n) => ({ label: newsTime(n.time), value: n.title }));
      list.replaceChildren(
        ...news.map((n) => {
          const link = outside(n.url, 'wt-news-link', n.title);
          const row = h(
            'div',
            { class: 'wt-news-row' },
            h('span', { class: 'wt-news-time' }, newsTime(n.time)),
            h('span', { class: 'wt-news-of' }, n.symbols.slice(0, 3).map((s) => h('button', { type: 'button', class: 'wt-code', on: { click: () => commands.run('markets.chart', { symbol: s }) } }, names.get(s) ?? s)), n.symbols.length > 3 && h('span', { class: 'muted', title: n.symbols.slice(3).map((s) => names.get(s) ?? s).join(', ') }, `+${n.symbols.length - 3}`)),
            link,
            h('span', { class: 'wt-news-paper' }, n.paper ?? ''),
          );
          itemMenu(row, () => ({ symbol: n.symbols[0], block: 'news', large: true, all: values }), () => ({ label: newsTime(n.time), value: n.title, url: n.url }));
          return row;
        }),
        ...(news.length === 0 ? [h('div', { class: 'empty' }, t(off ? 'wt.news.off' : waiting > 0 ? 'det.wait' : 'wt.news.none'))] : []),
      );
    },
    destroy: () => undefined,
  };
}
