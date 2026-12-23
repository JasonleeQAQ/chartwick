import type { ContextEntry, MenuProvider } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { addToMenu, flagMenu } from '../../panels/watchlist/menus';
import type { Story } from './api';
import { CHART, isOnlyPaper, type Part } from './flow';
import { flows } from './flows';
import { news, type Surface } from './state';
import { titleOf } from './title';

const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });
const MOST = 8;

/** One entry, or one for each of several symbols */
const each = (symbols: readonly string[], label: string, icon: string, make: (symbol: string) => ContextEntry): ContextEntry | null =>
  symbols.length > 1 ? { label, icon, submenu: symbols.slice(0, MOST).map((s) => ({ ...(make(s) as object), label: shortSymbol(s), icon: '' }) as ContextEntry) } : symbols[0] ? make(symbols[0]) : null;

export const storyMenu: MenuProvider = (x) => {
  const { story: s, on } = x.data as { story: Story; on: Surface };
  const symbols = s.symbols ?? [];
  const papers = s.more ?? [];
  const { flow } = news.get(on);
  const named = (name: string): object => ({ vars: { name } });
  return [
    { id: 'flag', order: 5, items: symbols.length === 1 ? [cmd('watchlist.flag', { symbol: symbols[0] }), flagMenu(symbols)] : [] },
    {
      id: 'open',
      order: 10,
      items: [
        cmd('news.openStory', { url: s.url }, s.paper ? { label: 'news.openAt', vars: { name: s.paper } } : {}),
        papers.length > 0 && { label: 'news.openOther', icon: 'external', submenu: papers.map((p) => cmd('news.openStory', { url: p.url }, { label: p.paper, icon: '' })) },
        each(symbols, 'news.chart.of', 'chart', (symbol) => cmd('news.chart', { symbol }, { label: 'news.chart', vars: { name: shortSymbol(symbol) } })),
        symbols.length === 1 && cmd('symbol.openTab', { symbol: symbols[0] }),
        symbols.length === 1 && cmd('symbol.info', { symbol: symbols[0] }),
      ],
    },
    {
      id: 'look',
      order: 20,
      items: [
        each(symbols, 'news.onlySymbol.of', 'filter', (symbol) => cmd('news.onlySymbol', { on, symbol }, named(shortSymbol(symbol)))),
        symbols.length === 0 && s.markets?.length === 1 && cmd('news.onlyMarket', { on, market: s.markets[0] }, named(t(`news.market.${s.markets[0]}`))),
        s.paper !== undefined && s.paper !== '' && cmd('news.onlyPaper', { on, paper: s.paper }, named(s.paper)),
        s.paper !== undefined && s.paper !== '' && !isOnlyPaper(flow, s.paper) && cmd('news.hidePaper', { on, paper: s.paper }, named(s.paper)),
      ],
    },
    {
      id: 'alert',
      order: 30,
      items: [
        each(symbols, 'news.alert.of', 'alarm', (symbol) => (s.kind === 'filing' ? cmd('alert.create', { symbol, event: { kind: 'filing' } }, { label: 'news.alert.filing', vars: { name: shortSymbol(symbol) } }) : cmd('news.alert', { symbol }, { label: 'news.alert.for', vars: { name: shortSymbol(symbol) } }))),
        symbols.length === 0 && news.get(on).open !== '' && cmd('news.alert', { id: news.get(on).open }, { label: 'news.alert.flow' }),
        symbols.length === 1 && s.kind === 'news' && cmd('news.notify', { symbol: symbols[0] }, { label: 'news.notify.of', vars: { name: shortSymbol(symbols[0]) } }),
      ],
    },
    { id: 'place', order: 40, items: symbols.length === 1 ? [addToMenu(symbols)] : [] },
    { id: 'edit', order: 50, items: [cmd('news.copyTitle', { text: titleOf(s) }), cmd('news.copyLink', { url: s.url })] },
  ];
};

/** A saved flow; without an id the list with all the news. */
export const flowMenu: MenuProvider = (x) => {
  const { id = '', on } = x.data as { id?: string; on: Surface };
  const a = { on, id };
  const open = news.get(on).open === id;
  if (!flows.get(id)) return [{ id: 'open', order: 10, items: [!open && cmd('news.flow.open', a, { checked: undefined }), cmd('news.clear', { on }), cmd('news.flow.saveAs', { on })] }];
  return [
    {
      id: 'open',
      order: 10,
      items: [!open && cmd('news.flow.open', a, { checked: undefined }), open && cmd('news.flow.save', { on }), open && cmd('news.flow.revert', { on }), open && cmd('news.flow.saveAs', { on })],
    },
    { id: 'alert', order: 30, items: [cmd('news.notify', { id }), cmd('news.alert', { id }, { label: 'news.alert.flow' })] },
    { id: 'edit', order: 50, items: [cmd('news.flow.rename', a), cmd('news.flow.copy', a), cmd('news.flow.move', { ...a, step: -1 }), cmd('news.flow.move', { ...a, step: 1 }, { label: 'news.flow.right', icon: 'chevron-right' })] },
    { id: 'remove', order: 90, items: [cmd('news.flow.delete', a, { danger: true })] },
  ];
};

/** One of the filters */
export const partMenu: MenuProvider = (x) => {
  const { part, on } = x.data as { part: Part; on: Surface };
  const { flow, open } = news.get(on);
  return [
    { id: 'edit', order: 10, items: [part === 'words' && cmd('news.words', { on }), cmd('news.clearOne', { on, part }), cmd('news.clear', { on })] },
    { id: 'alert', order: 30, items: [part === 'about' && flow.symbol !== '' && cmd('news.notify', { symbol: flow.symbol }), part === 'about' && flow.watchlist !== '' && cmd('news.alert', { watchlist: flow.watchlist })] },
    { id: 'save', order: 50, items: [open !== '' && cmd('news.flow.save', { on }), open !== '' && cmd('news.flow.revert', { on }), cmd('news.flow.saveAs', { on })] },
  ];
};

/** The list as a whole: a day, or the empty place below the stories */
export const listMenu: MenuProvider = (x) => {
  const { on } = x.data as { on: Surface };
  const { flow, open } = news.get(on);
  return [
    { id: 'look', order: 10, items: [cmd('news.refresh', { on }), cmd('news.clear', { on }), cmd('news.words', { on })] },
    {
      id: 'alert',
      order: 30,
      items: [open !== '' && cmd('news.notify', { id: open }), open !== '' && cmd('news.alert', { id: open }, { label: 'news.alert.flow' }), flow.symbol !== '' && open === '' && cmd('news.notify', { symbol: flow.symbol })],
    },
    { id: 'save', order: 50, items: [open !== '' && cmd('news.flow.save', { on }), cmd('news.flow.saveAs', { on }), cmd('news.copyAll', { on })] },
    { id: 'marks', order: 60, items: [flow.symbol === CHART && cmd('chart.events.news', undefined, { label: 'news.marks', toggle: true, icon: 'chart' })] },
  ];
};
