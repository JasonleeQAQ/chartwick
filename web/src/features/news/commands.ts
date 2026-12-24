import { charts } from '../../chart/host';
import type { ChartEvent } from '../../chart/events/source';
import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { alerts } from '../../panels/alerts/service';
import { webPage } from '../../panels/details/news';
import { watchlists } from '../../panels/watchlist/service';
import { writeText } from '../../ui/clipboard';
import { promptDialog } from '../../ui/dialog';
import { toast } from '../../ui/toast';
import { CHART, empty, flip, hidePaper, isFiltered, isOnlyPaper, isSet, LANGS, MOST_WORDS, ofList, ofSymbol, onlyMarket, onlyPaper, ownLang, readFlow, without, type Flow, type Lang, type Market, type Part, type What } from './flow';
import { flows } from './flows';
import './icons';
import { ownMenu } from '../../panels/own-menu';
import { flowMenu, partMenu, listMenu, storyMenu } from './menus';
import './messages';
import { canNotice, hasNotice, makeNotice, noticeOf } from './notice';
import { news, resolved, type Surface } from './state';

/** What the commands take; `on` is the list that is meant, the one of the page when missing. */
export interface Arg {
  on?: Surface;
  id?: string;
  symbol?: string;
  watchlist?: string;
  paper?: string;
  market?: Market;
  what?: What;
  lang?: Lang;
  part?: Part;
  text?: string;
  url?: string;
  step?: number;
  flow?: Partial<Flow>;
}
const read = (raw: unknown): Arg => (raw ?? {}) as Arg;
const at = (raw: unknown): Surface => read(raw).on ?? 'page';
const of = (raw: unknown): Flow => news.get(at(raw)).flow;
const hidden = { category: 'view', hidden: true } as const;

/** Lists on screen, so that a command can have one asked again. */
export const shownNews = new Map<Surface, { refresh(): void; copyAll(): string }>();

async function copy(text: string): Promise<void> {
  await writeText(text);
  toast({ title: t('news.copied'), timeout: 2000 });
}

const askName = async (title: string, value: string, but = ''): Promise<string | undefined> =>
  (await promptDialog({ title, label: t('news.flow.name'), value, confirm: t('common.save'), validate: (v) => (flows.names(but).includes(v) ? t('news.flow.taken') : null) }))?.trim().slice(0, 60);

/** A name for what the filters say, to begin with */
export function flowTitle(f: Flow): string {
  const about = f.symbol === CHART ? t('news.about.chart') : f.symbol ? shortSymbol(f.symbol) : f.watchlist ? t(watchlists.get(f.watchlist)?.name || 'watch.unnamed') : '';
  const markets = f.markets.map((m) => t(`news.market.${m}`)).join(', ');
  return [about, markets, f.what === 'news' ? '' : t(`news.what.${f.what}`), f.words, f.papers.join(', ')].filter(Boolean).join(' · ').slice(0, 60) || t('news.all');
}

/** The saved flow meant: the one named, or the one that is open. */
const flowOf = (raw: unknown) => {
  const { id } = read(raw);
  return id === undefined ? news.opened(at(raw)).doc : flows.get(id);
};

const filter = (id: string, title: string, icon: string | undefined, checked: ((f: Flow, a: Arg) => boolean) | undefined, by: (f: Flow, a: Arg) => Flow): Command => ({
  ...hidden,
  id,
  title,
  icon,
  checked: checked && ((raw) => checked(of(raw), read(raw))),
  run: (raw) => {
    const a = read(raw);
    news.change(at(raw), (f) => by(f, a));
    // Asked for on a chart or in the details of a symbol: the page has the answer.
    if (a.on === undefined) return commands.run('markets.view', { tab: 'news' });
  },
});

const filters: Command[] = [
  filter('news.onlySymbol', 'news.onlySymbol', 'filter', (f, a) => f.symbol === a.symbol, (f, a) => (f.symbol === a.symbol ? without(f, 'about') : ofSymbol(f, a.symbol ?? ''))),
  filter('news.list', 'news.about.list', undefined, (f, a) => f.watchlist === a.watchlist && f.symbol === '', (f, a) => ofList(f, a.watchlist ?? '')),
  filter('news.onlyPaper', 'news.onlyPaper', 'filter', (f, a) => isOnlyPaper(f, a.paper ?? ''), (f, a) => onlyPaper(f, a.paper ?? '')),
  filter('news.paper', 'news.papers', undefined, (f, a) => f.papers.includes(a.paper ?? ''), (f, a) => ({ ...f, papers: flip(f.papers, a.paper ?? ''), without: [] })),
  filter('news.hidePaper', 'news.hidePaper', 'eye-off', (f, a) => f.without.includes(a.paper ?? ''), (f, a) => hidePaper(f, a.paper ?? '')),
  filter('news.onlyMarket', 'news.onlyMarket', 'filter', (f, a) => f.markets.length === 1 && f.markets[0] === a.market, (f, a) => (a.market ? onlyMarket(f, a.market) : f)),
  filter('news.market', 'news.markets', undefined, (f, a) => f.markets.includes(a.market as Market), (f, a) => ({ ...f, markets: a.market ? flip(f.markets, a.market) : [] })),
  filter('news.what', 'news.what', undefined, (f, a) => f.what === a.what, (f, a) => ({ ...f, what: a.what ?? 'news' })),
  filter('news.lang', 'news.langs', undefined, (f, a) => f.langs.includes(a.lang as Lang), (f, a) => {
    const next = flip(f.langs, a.lang as Lang);
    // The last one cannot be taken away: the other comes instead.
    return { ...f, langs: next.length > 0 ? next : LANGS.filter((l) => l !== a.lang) };
  }),
  { ...filter('news.clearOne', 'news.clearOne', 'x', undefined, (f, a) => (a.part ? without(f, a.part) : f)), when: (raw) => isSet(of(raw), read(raw).part ?? 'about') },
  { ...filter('news.clear', 'news.clear', 'x', undefined, () => empty()), when: (raw) => isFiltered(of(raw)) },
];

const about = (raw: unknown) => {
  const { symbol, id } = read(raw);
  return id ? { flow: id } : { symbol: symbol === CHART ? charts.active()?.symbol : symbol };
};

const list: Command[] = [
  { id: 'markets.news', title: 'news.title', category: 'view', icon: 'newspaper', run: () => commands.run('markets.view', { tab: 'news' }) },
  {
    ...hidden,
    id: 'news.open',
    title: 'news.title',
    icon: 'newspaper',
    run: (raw) => {
      const { flow } = read(raw);
      if (flow) news.set('page', { flow: { ...empty(), ...readFlow({ langs: [ownLang()], ...flow }) }, open: '' });
      return commands.run('markets.view', { tab: 'news' });
    },
  },
  {
    ...hidden,
    id: 'news.openStory',
    title: 'news.openStory',
    icon: 'external',
    when: (raw) => webPage(read(raw).url) !== null,
    run: (raw) => {
      const url = webPage(read(raw).url);
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    },
  },
  { ...hidden, id: 'news.copyTitle', title: 'news.copyTitle', icon: 'copy', run: (raw) => copy(read(raw).text ?? '') },
  { ...hidden, id: 'news.copyLink', title: 'news.copyLink', icon: 'link', when: (raw) => webPage(read(raw).url) !== null, run: (raw) => copy(read(raw).url ?? '') },
  { ...hidden, id: 'news.copyAll', title: 'news.copyAll', icon: 'copy', when: (raw) => Boolean(shownNews.get(at(raw))?.copyAll()), run: (raw) => copy(shownNews.get(at(raw))?.copyAll() ?? '') },
  { ...hidden, id: 'news.refresh', title: 'news.refresh', icon: 'refresh', when: (raw) => shownNews.has(at(raw)), run: (raw) => shownNews.get(at(raw))?.refresh() },
  {
    ...hidden,
    id: 'news.chart',
    title: 'news.chart',
    icon: 'chart',
    when: (raw) => Boolean(read(raw).symbol) && charts.active() !== null,
    run: (raw) => {
      charts.host?.setSymbol(read(raw).symbol ?? '');
      commands.run('markets.close');
    },
  },
  {
    ...hidden,
    id: 'news.words',
    title: 'news.words.edit',
    icon: 'search',
    run: async (raw) => {
      const f = of(raw);
      const got = await (await import('./words')).askWords(f.words, f.not, MOST_WORDS);
      if (got) news.change(at(raw), (now) => ({ ...now, ...got }));
    },
  },
  {
    ...hidden,
    id: 'news.alert',
    title: 'news.alert',
    category: 'alert',
    icon: 'alarm',
    when: (raw) => canNotice(about(raw)) || Boolean(read(raw).watchlist),
    run: (raw) => {
      const { symbol, watchlist, id, text } = read(raw);
      return commands.run('alert.create', { symbol: id || watchlist ? undefined : (symbol ?? ''), watchlist, event: { kind: 'story', flow: id, words: text } });
    },
  },
  {
    ...hidden,
    id: 'news.notify',
    title: 'news.notify',
    category: 'alert',
    icon: 'bell',
    when: (raw) => canNotice(about(raw)),
    checked: (raw) => hasNotice(about(raw)),
    // Ticked again, it is taken back.
    run: async (raw) => {
      const x = about(raw);
      const there = noticeOf(alerts.list, x);
      if (there) return void (await commands.run('alert.delete', { ids: [there.id] }));
      const made = await makeNotice(x, read(raw).lang ?? (x.flow ? '' : ownLang()));
      const name = x.flow ? (flows.get(x.flow)?.data.name ?? '') : shortSymbol(x.symbol ?? '');
      toast({ title: t('news.notify.made', { name }), body: t('news.notify.how'), onClick: () => void commands.run('alert.locate', { ids: [made.id] }) });
    },
  },
];

const saved: Command[] = [
  {
    ...hidden,
    id: 'news.flow.open',
    title: 'news.flow.open',
    icon: 'folder',
    checked: (raw) => news.get(at(raw)).open === (read(raw).id ?? ''),
    // Without an id: all the news, no flow of one's own.
    run: (raw) => {
      const { id } = read(raw);
      const d = id ? flows.get(id) : undefined;
      if (id && !d) return;
      news.set(at(raw), { flow: d ? d.data.flow : empty(), open: d?.id ?? '' });
      if (read(raw).on === undefined) return commands.run('markets.view', { tab: 'news' });
    },
  },
  {
    ...hidden,
    id: 'news.flow.save',
    title: 'news.flow.save',
    icon: 'save',
    when: (raw) => news.opened(at(raw)).changed,
    run: async (raw) => {
      const { doc } = news.opened(at(raw));
      if (!doc) return;
      await flows.change(doc.id, { flow: of(raw) });
      toast({ title: t('news.flow.saved', { name: doc.data.name }), timeout: 2000 });
    },
  },
  {
    ...hidden,
    id: 'news.flow.saveAs',
    title: 'news.flow.saveAs',
    icon: 'plus',
    run: async (raw) => {
      const f = of(raw);
      const name = await askName(t('news.flow.saveAs').replace('…', ''), flowTitle(f));
      if (!name) return;
      news.set(at(raw), { open: await flows.add(name, f) });
      toast({ title: t('news.flow.saved', { name }), timeout: 2000 });
    },
  },
  {
    ...hidden,
    id: 'news.flow.revert',
    title: 'news.flow.revert',
    icon: 'undo',
    when: (raw) => news.opened(at(raw)).changed,
    run: (raw) => {
      const { doc } = news.opened(at(raw));
      if (doc) news.set(at(raw), { flow: doc.data.flow });
    },
  },
  {
    ...hidden,
    id: 'news.flow.rename',
    title: 'news.flow.rename',
    icon: 'pencil',
    when: (raw) => flowOf(raw) !== undefined,
    run: async (raw) => {
      const d = flowOf(raw);
      const name = d && (await askName(t('news.flow.rename').replace('…', ''), d.data.name, d.id));
      if (d && name) await flows.change(d.id, { name });
    },
  },
  {
    ...hidden,
    id: 'news.flow.copy',
    title: 'news.flow.copy',
    icon: 'copy',
    when: (raw) => flowOf(raw) !== undefined,
    run: async (raw) => {
      const d = flowOf(raw);
      if (d) await flows.add(d.data.name, d.data.flow, d.id);
    },
  },
  {
    ...hidden,
    id: 'news.flow.move',
    title: 'news.flow.left',
    icon: 'chevron-left',
    when: (raw) => {
      const ids = flows.list().map((d) => d.id);
      const to = ids.indexOf(flowOf(raw)?.id ?? '') + (read(raw).step ?? 0);
      return flowOf(raw) !== undefined && to >= 0 && to < ids.length;
    },
    run: (raw) => {
      const d = flowOf(raw);
      if (d) return flows.move(d.id, read(raw).step ?? 0);
    },
  },
  {
    ...hidden,
    id: 'news.flow.delete',
    title: 'news.flow.delete',
    icon: 'trash',
    when: (raw) => flowOf(raw) !== undefined,
    run: async (raw) => {
      const d = flowOf(raw);
      if (!d) return;
      await flows.remove(d.id);
      toast({ title: t('news.flow.deleted', { name: d.data.name }), body: t('news.flow.deleted.undo'), onClick: () => void flows.restore(d.id, d.data) });
    },
  },
];

/** What of the news is there before its list is: commands, menus and the switches for a notice. */
export function registerNews(): () => void {
  const named = (): void => {
    // An alert is called by the name of its flow.
    if (alerts.list.some((a) => a.type === 'event')) alerts.events.emit('changed', undefined);
  };
  const off = [
    commands.register([...list, ...filters, ...saved]),
    contextMenus.register('news.story', storyMenu),
    contextMenus.register('news.flow', flowMenu),
    contextMenus.register('news.filter', partMenu),
    contextMenus.register('news.list', listMenu),
    ownMenu('news', 'news.list', () => ({ on: 'panel' })),
    contextMenus.register('chart.event', (x) => {
      const symbol = x.chart?.symbol;
      if ((x.data as ChartEvent | undefined)?.kind !== 'news' || !symbol) return [];
      return [
        { id: 'view', order: 10, items: [{ command: 'news.onlySymbol', arg: { symbol }, label: 'news.of', vars: { name: shortSymbol(symbol) }, icon: 'newspaper', checked: undefined }] },
        { id: 'alert', order: 30, items: [{ command: 'news.notify', arg: { symbol } }] },
      ];
    }),
    contextMenus.register('chart.timeAxis', (x) => {
      const symbol = x.chart?.symbol;
      return [{ id: 'alert', order: 30, items: [symbol && x.chart?.settings.get().events.news ? { command: 'news.notify', arg: { symbol }, label: 'news.notify.of', vars: { name: shortSymbol(symbol) } } : null] }];
    }),
    contextMenus.register('details.block', (x) => {
      const { block, symbol } = x.data as { block: string; symbol: string };
      if (block !== 'news') return [];
      const vars = { name: shortSymbol(symbol) };
      return [
        { id: 'open', order: 20, items: [{ command: 'news.onlySymbol', arg: { symbol }, label: 'news.of', vars, icon: 'newspaper', checked: undefined }] },
        { id: 'alert', order: 25, items: [{ command: 'news.notify', arg: { symbol }, label: 'news.notify.of', vars }, { command: 'news.alert', arg: { symbol } }] },
      ];
    }),
    flows.events.on('changed', named),
  ];
  return () => off.reverse().forEach((f) => f());
}

/** The flow a list shows, as the server takes it, null while a chart is not there yet. */
export function askedOf(on: Surface): Flow | null {
  const f = resolved(news.get(on).flow);
  return news.get(on).flow.symbol === CHART && f.symbol === '' ? null : f;
}
