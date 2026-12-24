import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuProvider } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { workspace } from '../../layout/workspace';
import { quotes } from '../../net/market';
import type { BlockId } from '../../panels/details/settings';
import { GROUPS, type Group } from '../../panels/watchlist/arrange';
import { addToMenu, flagMenu } from '../../panels/watchlist/menus';
import { watchlists } from '../../panels/watchlist/service';
import { writeText } from '../../ui/clipboard';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import { toCsv, toTabs } from '../paper/csv';
import { hasColumns, TABLES, TABS, type TableTab } from './model';
import { tableSettings } from './settings';
import type { Part } from './view';

interface Arg {
  group?: Group;
  tab?: TableTab;
  col?: string;
  up?: boolean;
}
const read = (raw: unknown): Arg => (raw ?? {}) as Arg;
const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

const tableCommands = (part: () => Part | null): Command[] => {
  const hidden = { category: 'view', hidden: true } as const;
  const sorted = () => {
    const s = tableSettings.get();
    return s.sort[s.tab];
  };
  const order = (sort: { col: string; up: boolean } | undefined): void => {
    const s = tableSettings.get();
    tableSettings.set({ sort: { ...s.sort, [s.tab]: sort } });
  };
  return [
    { ...hidden, id: 'watchTable.tab', title: 'wt.title', checked: (raw) => tableSettings.get().tab === read(raw).tab, run: (raw) => tableSettings.set({ tab: read(raw).tab }) },
    { ...hidden, id: 'watchTable.dollars', title: 'wt.dollars', checked: () => tableSettings.get().dollars, run: () => tableSettings.set({ dollars: !tableSettings.get().dollars }) },
    {
      ...hidden,
      id: 'watchTable.sort',
      title: 'mkt.sort.down',
      icon: 'sort',
      checked: (raw) => {
        const { col, up } = read(raw);
        return up !== undefined && sorted()?.col === col && sorted()?.up === up;
      },
      // The head of a column goes one way, the other way, and back to the order of the list.
      run: (raw) => {
        const { col, up } = read(raw);
        if (!col) return;
        if (up !== undefined) return order({ col, up });
        const now = sorted();
        const first = col === 'symbol';
        order(now?.col !== col ? { col, up: first } : now.up === first ? { col, up: !first } : undefined);
      },
    },
    {
      ...hidden,
      id: 'watchTable.group',
      title: 'watch.group',
      checked: (raw) => tableSettings.get().group === read(raw).group,
      run: (raw) => {
        const { group } = read(raw);
        if (group) tableSettings.set({ group });
      },
    },
    { ...hidden, id: 'watchTable.order', title: 'wt.order', icon: 'list', when: () => sorted() !== undefined, run: () => order(undefined) },
    {
      ...hidden,
      id: 'watchTable.copy',
      title: 'wt.copy',
      icon: 'copy',
      when: () => part()?.table !== undefined,
      run: async () => {
        const x = part()?.table?.();
        if (!x) return;
        await writeText([x.head, ...x.rows].map(toTabs).join('\n'));
        toast({ title: t('det.copied'), timeout: 1500 });
      },
    },
    {
      ...hidden,
      id: 'watchTable.export',
      title: 'mkt.export',
      icon: 'download',
      when: () => part()?.table !== undefined,
      run: () => {
        const x = part()?.table?.();
        const name = (watchlists.active()?.name || t('watch.unnamed')).replace(/[^\w\u4e00-\u9fff.-]+/g, '-');
        if (x) saveFile(`${name}-${tableSettings.get().tab}-${new Date().toISOString().slice(0, 10)}.csv`, new Blob([toCsv(x.head, x.rows)], { type: 'text/csv;charset=utf-8' }));
      },
    },
  ];
};

/** The block of the details that tells more of what a table has */
const BLOCK: Partial<Record<TableTab, BlockId>> = { price: 'facts', financials: 'financials', performance: 'performance', risk: 'risk', technical: 'rating', earnings: 'earnings', dividends: 'dividends' };

/** The charts of the layout by place, when there are several. */
const chartsMenu = (symbol: string): ContextEntry | false => {
  const places = workspace.places();
  return (
    places.length > 1 && {
      label: 'layout.openIn',
      icon: 'layout',
      submenu: places.map((p, to) => cmd('markets.chart', { symbol, to }, { label: 'layout.place', icon: '', vars: { n: to + 1, symbol: shortSymbol(p.symbol), tf: p.tf } })),
    }
  );
};
const tabsMenu = (): ContextEntry => ({ label: 'wt.show', icon: 'eye', submenu: TABS.map((tab) => cmd('watchTable.tab', { tab }, { label: `wt.tab.${tab}` })) });

/** Under what the rows stand; apart from the panel, which is seen beside it */
const groupMenu = (): ContextEntry => ({ label: 'watch.group', icon: 'list', submenu: GROUPS.map((group) => cmd('watchTable.group', { group }, { label: `watch.group.${group}` })) });

const rowMenu: MenuProvider = (x) => {
  const { symbol, tab, value, row } = x.data as { symbol: string; tab: TableTab; value?: string; row: string };
  const a = { symbol };
  const block = BLOCK[tab];
  const us = symbol.startsWith('US:');
  const more = block && (us || !['financials', 'earnings', 'dividends'].includes(tab));
  return [
    { id: 'flag', order: 5, items: [cmd('watchlist.flag', a), flagMenu([symbol])] },
    { id: 'open', order: 10, items: [cmd('markets.chart', a), chartsMenu(symbol), cmd('markets.newCell', a), more && cmd('details.enlarge', { symbol, block }, { label: 'wt.more', vars: { name: t(`det.${block}`) } }), cmd('symbol.openTab', a), cmd('symbol.info', a)] },
    { id: 'alert', order: 30, items: [cmd('alert.create', { symbol, price: quotes.get(symbol)?.last }, { label: 'alert.new.on', vars: { symbol: shortSymbol(symbol) } }), cmd('markets.compare', a)] },
    { id: 'place', order: 40, items: [addToMenu([symbol])] },
    { id: 'edit', order: 50, items: [cmd('note.edit', a), value !== undefined && cmd('details.copy', { text: value }), cmd('details.copy', { text: row }, { label: 'mkt.copyRow' }), cmd('symbol.copy', a)] },
    { id: 'look', order: 60, items: [tabsMenu(), groupMenu(), cmd('watchTable.dollars')] },
    { id: 'remove', order: 90, items: [cmd('watchlist.remove', a, { danger: true })] },
  ];
};

const headerMenu: MenuProvider = (x) => {
  const { col } = x.data as { col: string | null };
  const { tab } = tableSettings.get();
  return [
    {
      id: 'sort',
      order: 10,
      items: [
        col !== null && cmd('watchTable.sort', { col, up: true }, { label: 'mkt.sort.up', icon: 'arrow-up' }),
        col !== null && cmd('watchTable.sort', { col, up: false }, { label: 'mkt.sort.down', icon: 'arrow-down' }),
        hasColumns(tab) && tableSettings.get().sort[tab] !== undefined && cmd('watchTable.order'),
      ],
    },
    { id: 'look', order: 60, items: [tabsMenu(), hasColumns(tab) && groupMenu(), hasColumns(tab) && cmd('watchTable.dollars')] },
    { id: 'file', order: 80, items: hasColumns(tab) && TABLES[tab].length > 0 ? [cmd('watchTable.copy'), cmd('watchTable.export')] : [] },
  ];
};

const shareMenu: MenuProvider = (x) => {
  const { symbols, text } = x.data as { symbols: string[]; text: string };
  return [
    { id: 'edit', order: 50, items: [cmd('details.copy', { text }), symbols.length > 0 && flagMenu(symbols), symbols.length > 0 && addToMenu(symbols)] },
    { id: 'look', order: 60, items: [tabsMenu()] },
  ];
};

/** Menus and commands of the table, as long as it is open */
export function registerTableMenus(part: () => Part | null): () => void {
  const off = [
    commands.register(tableCommands(part)),
    contextMenus.register('watchTable.row', rowMenu),
    contextMenus.register('watchTable.header', headerMenu),
    contextMenus.register('watchTable.share', shareMenu),
  ];
  return () => off.forEach((f) => f());
}
