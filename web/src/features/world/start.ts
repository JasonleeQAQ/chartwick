import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { getLang, t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { workspace } from '../../layout/workspace';
import { isAbort } from '../../net/api';
import { quotes } from '../../net/market';
import { itemMenu } from '../../panels/details/block';
import { newsTime, outside } from '../../panels/details/news';
import '../../panels/details/company-messages';
import { facts } from '../../panels/watchlist/facts';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { askLists, Poll } from '../markets/data';
import { askLine, drawLine } from '../markets/line';
import { mt } from '../markets/market';
import { createCards, fillBreadth, listsOf } from '../markets/movers-cards';
import type { View } from '../markets/page';
import { waiting as waitText, type Status } from '../markets/status';
import { feed } from '../watchtable/feed';
import { onChartZone, zoneNow } from '../calendar/state';
import { mergeNews } from '../watchtable/news';
import { registerWorldRows } from './menus';
import { NEWS, TILES } from './places';
import { cellText, codeOf, lateText, nameOf, rowText, toneOf, valuesNow } from './text';
import { createToday } from './today';
import './world.css';

const LINE = { w: 132, h: 34 };
/** Of all the lists of the movers those that fit */
const LISTS = ['gainers', 'losers', 'active'];
const HEADLINES = 12;
/** Without a price for so long, no source has one. */
const PATIENCE = 12_000;

/** The markets at a glance: the main ones as small charts, what moves, what is announced, headlines. */
export function createStart(status: Status): View {
  const off = new Disposer();
  let asking: AbortController | null = null;
  let current = charts.active()?.symbol ?? '';
  let gone = false;
  const began = Date.now();

  const title = (text: string, run: () => void, ...more: HTMLElement[]): HTMLElement => h('div', { class: 'wd-head' }, h('h2', null, h('button', { type: 'button', class: 'mv-title', on: { click: run } }, text, icon('chevron-right'))), more);
  const follow = debounce((symbol: string) => commands.run('markets.show', { symbol }), 250);
  const open = (symbol: string): void => {
    follow.cancel();
    commands.run('markets.chart', { symbol });
  };

  const tiles = new Map(
    TILES.map((symbol) => {
      const parts = { code: h('small'), last: h('b'), pct: h('span'), line: h('span', { class: 'wd-tile-line' }) };
      const el = h(
        'button',
        { type: 'button', class: 'wd-tile', data: { symbol }, on: { click: () => (isPhone() ? open(symbol) : follow(symbol)), dblclick: () => open(symbol) } },
        h('span', { class: 'wd-tile-name' }, nameOf(symbol)),
        parts.code,
        h('span', { class: 'wd-tile-now' }, parts.last, parts.pct),
        parts.line,
      );
      menuTarget(el, () => ({ target: 'world.row', ids: [symbol], data: { symbol, text: rowText(symbol), price: valuesNow(symbol).last }, title: nameOf(symbol) }));
      return [symbol, { el, ...parts }] as const;
    }),
  );
  const silent = h('p', { class: 'wd-note', hidden: true });
  const paint = (): void => {
    const quiet: string[] = [];
    for (const [symbol, tile] of tiles) {
      const now = valuesNow(symbol);
      setText(tile.code, [codeOf(symbol), lateText(symbol)].filter(Boolean).join(' · '));
      setText(tile.last, now.last === undefined ? '' : cellText(symbol, 'last', now.last));
      setText(tile.pct, now.last === undefined ? '' : cellText(symbol, 'pct', now.pct));
      tile.pct.className = toneOf('pct', now.pct);
      tile.el.classList.toggle('current', symbol === current);
      tile.el.hidden = now.last === undefined && Date.now() - began > PATIENCE;
      if (tile.el.hidden) quiet.push(nameOf(symbol));
    }
    silent.hidden = quiet.length === 0;
    setText(silent, t('world.silent', { names: quiet.join(', ') }));
  };
  /** One after the other: the server gives those it has to ask for one turn at a time, and refuses who does not wait. */
  const drawLines = async (): Promise<void> => {
    for (const [symbol, tile] of tiles) {
      if (gone) return;
      const closes = await askLine(symbol);
      if (closes) tile.line.replaceChildren(drawLine(closes, LINE.w, LINE.h));
    }
  };

  const cards = createCards();
  // As high as the lists will be: what is below them is not pushed away from under the pointer.
  cards.el.append(...LISTS.map((_, i) => h('section', { class: 'mv-card wd-soon', 'aria-hidden': i > 0 ? 'true' : undefined }, i === 0 && waitText())));
  const breadth = h('div', { class: 'mv-breadth' });
  const loadMovers = (): void => {
    asking?.abort();
    const own = (asking = new AbortController());
    askLists(listsOf(5), own.signal).then(
      (r) => {
        if (own.signal.aborted) return;
        poll.answered(r.state);
        status.answered({ ...r, rows: [], technical: undefined }, mt('mkt.all', { n: r.total.toLocaleString('en-US') }));
        fillBreadth(breadth, r);
        cards.draw(LISTS.flatMap((id) => r.tops.filter((x) => x.id === id && x.rows.length > 0)));
      },
      (err: Error) => {
        if (own.signal.aborted || isAbort(err)) return;
        poll.failed();
        cards.el.querySelectorAll('.wd-soon').forEach((x) => x.remove());
        status.failed(err);
      },
    );
  };
  const poll = new Poll(loadMovers);

  const today = createToday();
  const news = h('div', { class: 'wd-news' });
  const newsPart = h('section', { data: { part: 'news' }, 'aria-label': t('world.news') }, h('div', { class: 'wd-head' }, h('h2', null, t('world.news'))), news);
  let sig = '';
  const drawNews = (): void => {
    const lang = getLang() === 'zh' ? 'zh' : 'en';
    feed.want(NEWS.map((symbol) => ({ kind: 'news', symbol, arg: lang })));
    const got = NEWS.map((symbol) => ({ symbol, reply: feed.get('news', symbol, lang) }));
    newsPart.hidden = got.some((x) => x.reply?.off);
    const list = mergeNews(got.map((x) => ({ symbol: x.symbol, list: x.reply?.data ?? [] }))).slice(0, HEADLINES);
    const waiting = got.some((x) => x.reply === undefined);
    const none = waiting ? 'world.wait' : got.every((x) => x.reply === null) ? 'world.none' : 'world.news.none';
    const now = JSON.stringify([list.map((n) => n.url), none, zoneNow()]);
    if (now === sig) return;
    sig = now;
    const values = () => list.map((n) => ({ label: newsTime(n.time), value: n.title }));
    news.replaceChildren(
      ...list.map((n) => {
        const link = outside(n.url, 'wd-headline', h('span', { class: 'wd-time' }, newsTime(n.time)), h('span', { class: 'wd-what' }, n.title, h('small', null, n.paper ?? '')));
        itemMenu(link, () => ({ symbol: n.symbols[0], block: 'news', large: true, all: values }), () => ({ label: newsTime(n.time), value: n.title, url: n.url }));
        return link;
      }),
      ...(list.length === 0 ? [h('p', { class: 'wd-note' }, t(none))] : [h('p', { class: 'wd-note' }, Array.from(new Set(list.map((n) => n.source))).join(', '))]),
    );
  };

  const all = (): void => {
    paint();
    drawNews();
  };
  const later = debounce(all, 150);
  const clock = window.setInterval(() => !document.hidden && all(), 60_000);
  const patience = window.setTimeout(paint, PATIENCE + 50);
  off.add(
    registerWorldRows(),
    onChartZone(() => later()),
    quotes.subscribe(TILES, paint),
    feed.events.on('changed', () => later()),
    facts.events.on('changed', () => later()),
    workspace.events.on('active', (c) => {
      current = c?.symbol ?? '';
      paint();
    }),
    () => (gone = true),
    () => window.clearInterval(clock),
    () => window.clearTimeout(patience),
    () => later.cancel(),
    () => follow.cancel(),
    () => feed.want([]),
    () => cards.destroy(),
    () => today.destroy(),
    () => poll.destroy(),
    () => asking?.abort(),
  );
  all();
  void drawLines();
  loadMovers();

  const el = h(
    'div',
    { class: 'mk-view wd' },
    h(
      'div',
      { class: 'wd-scroll wd-start', tabIndex: -1 },
      h('section', { data: { part: 'markets' }, 'aria-label': t('world.main') }, title(t('world.main'), () => commands.run('markets.world'), h('span', { class: 'wd-quiet' }, t('world.lines'))), h('div', { class: 'wd-tiles' }, [...tiles.values()].map((x) => x.el)), silent),
      h('section', { data: { part: 'movers' }, 'aria-label': t('mkt.tab.movers') }, title(t('mkt.tab.movers'), () => commands.run('markets.view', { tab: 'movers' }), breadth), cards.el),
      h(
        'div',
        { class: 'wd-pair' },
        h('section', { data: { part: 'calendar' }, 'aria-label': t('world.calendar') }, title(t('world.calendar'), () => commands.run('markets.calendar')), today.el),
        newsPart,
      ),
    ),
  );
  return {
    el,
    refresh: () => {
      feed.forget();
      all();
      loadMovers();
      today.refresh();
    },
    destroy: () => off.dispose(),
  };
}
