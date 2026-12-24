import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { watchlists } from '../../panels/watchlist/service';
import { commandItem, compactItems, openMenu, type MenuItem } from '../../ui/menu';
import { CHART, LANGS, MARKETS, MOST_PAPERS, WHATS, type Flow, type Part } from './flow';
import { flows } from './flows';
import { news, type Surface } from './state';

/** The menus behind the filters. All of them set the flow through commands, as the right-click menus do. */

const toggle = (id: string, arg: object, label: string): MenuItem | null =>
  commandItem(id, { arg, label, icon: undefined, keepOpen: true, now: () => commands.get(id)?.checked?.(arg) });
const one = (id: string, arg: object, label: string): MenuItem | null => commandItem(id, { arg, label, icon: undefined });
const listName = (id: string): string => watchlists.get(id)?.name || 'watch.unnamed';

function aboutItems(on: Surface): Array<MenuItem | null | false> {
  const { flow } = news.get(on);
  const own = charts.active()?.symbol;
  return [
    { id: 'all', label: t('news.about.all'), checked: flow.symbol === '' && flow.watchlist === '', run: () => commands.run('news.clearOne', { on, part: 'about' }) },
    one('news.onlySymbol', { on, symbol: CHART }, own ? t('news.about.chart.now', { name: shortSymbol(own) }) : t('news.about.chart')),
    { id: 'symbol', label: t('news.about.symbol'), icon: 'search', checked: flow.symbol !== '' && flow.symbol !== CHART, hint: flow.symbol && flow.symbol !== CHART ? shortSymbol(flow.symbol) : undefined, run: () => commands.run('symbol.search', { onPick: (symbol: string) => news.get(on).flow.symbol !== symbol && commands.run('news.onlySymbol', { on, symbol }) }) },
    'separator',
    { header: t('news.about.list') },
    ...[...watchlists.all(), ...watchlists.flagged()].map((w) => one('news.list', { on, watchlist: w.id }, t(w.name || 'watch.unnamed'))),
  ];
}

/** `papers` are those there are stories of, with how many. */
export function openPart(anchor: HTMLElement, part: Part, on: Surface, papers: ReadonlyArray<{ name: string; n: number }>): void {
  if (part === 'words') return void commands.run('news.words', { on });
  const { flow } = news.get(on);
  const items: Record<Exclude<Part, 'words'>, () => Array<MenuItem | null | false>> = {
    about: () => aboutItems(on),
    markets: () => MARKETS.map((market) => toggle('news.market', { on, market }, t(`news.market.${market}`))),
    what: () => WHATS.map((what) => one('news.what', { on, what }, t(`news.what.${what}`))),
    langs: () => LANGS.map((lang) => toggle('news.lang', { on, lang }, t(`news.lang.${lang}`))),
    papers: () => {
      const n = new Map(papers.map((p) => [p.name, p.n]));
      // Those that are chosen stay in the list when they have nothing at the moment.
      const names = Array.from(new Set([...flow.papers, ...papers.map((p) => p.name)])).filter((p) => !flow.without.includes(p));
      return [
        ...names.slice(0, MOST_PAPERS).map((paper) => ({ ...(toggle('news.paper', { on, paper }, paper) as object), hint: n.has(paper) ? String(n.get(paper)) : '' }) as MenuItem),
        flow.without.length > 0 && 'separator',
        flow.without.length > 0 && { header: t('news.hidden') },
        ...flow.without.map((paper) => toggle('news.hidePaper', { on, paper }, paper)),
        names.length === 0 && flow.without.length === 0 && { label: t('news.papers.none'), disabled: true, run: () => undefined },
      ];
    },
  };
  openMenu(anchor, compactItems([...items[part](), part !== 'about' && 'separator', part !== 'about' && commands.enabled('news.clearOne', { on, part }) && commandItem('news.clearOne', { arg: { on, part } })]), { sheet: true, title: t(`news.${part}`) });
}

/** What a filter is set to, in few words; '' for not at all */
export function partText(f: Flow, part: Part): string {
  const some = (list: string[]): string => (list.length > 2 ? String(list.length) : list.join(', '));
  switch (part) {
    case 'about':
      return f.symbol === CHART ? t('news.about.chart.now', { name: shortSymbol(charts.active()?.symbol ?? '') }) : f.symbol ? shortSymbol(f.symbol) : f.watchlist ? t(watchlists.get(f.watchlist) ? listName(f.watchlist) : 'alert.list.gone') : t('news.about.all');
    case 'markets':
      return some(f.markets.map((m) => t(`news.market.${m}`)));
    case 'what':
      return t(`news.what.${f.what}`);
    case 'langs':
      return f.langs.map((l) => t(`news.lang.${l}`)).join(', ');
    case 'papers':
      return [some(f.papers), f.without.length > 0 && t('news.papers.without', { n: f.without.length })].filter(Boolean).join(', ');
    case 'words':
      return [f.words, f.not && `− ${f.not}`].filter(Boolean).join(' ');
  }
}

/** Saved flows, with what can be done to each */
export function openFlows(anchor: HTMLElement, on: Surface): void {
  const own = flows.list();
  openMenu(
    anchor,
    compactItems([
      commandItem('news.flow.open', { arg: { on, id: '' }, label: t('news.all'), icon: undefined }),
      own.length > 0 && { header: t('news.flows') },
      ...own.map((d) =>
        commandItem('news.flow.open', {
          arg: { on, id: d.id },
          label: d.data.name,
          icon: undefined,
          actions: [
            { icon: 'chevron-up', title: 'news.flow.up', run: () => commands.run('news.flow.move', { on, id: d.id, step: -1 }) },
            { icon: 'chevron-down', title: 'news.flow.down', run: () => commands.run('news.flow.move', { on, id: d.id, step: 1 }) },
            { icon: 'pencil', title: 'news.flow.rename', run: () => commands.run('news.flow.rename', { on, id: d.id }) },
            { icon: 'trash', title: 'news.flow.delete', danger: true, run: () => commands.run('news.flow.delete', { on, id: d.id }) },
          ],
        }),
      ),
      'separator',
      commands.enabled('news.flow.save', { on }) === true && commandItem('news.flow.save', { arg: { on } }),
      commands.enabled('news.flow.revert', { on }) === true && commandItem('news.flow.revert', { arg: { on } }),
      commandItem('news.flow.saveAs', { arg: { on } }),
      news.opened(on).doc !== undefined && commandItem('news.flow.copy', { arg: { on } }),
      news.opened(on).doc !== undefined && commands.enabled('news.notify', { id: news.get(on).open }) === true && commandItem('news.notify', { arg: { id: news.get(on).open } }),
      news.opened(on).doc !== undefined && commands.enabled('news.alert', { id: news.get(on).open }) === true && commandItem('news.alert', { arg: { id: news.get(on).open }, label: t('news.alert.flow') }),
    ]),
    { sheet: true, title: t('news.flows') },
  );
}
