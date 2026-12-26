import { commands } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { panels } from '../../panels/registry';
import { backSteps } from '../../ui/back';
import './icons';
import './messages';
import type { MarketsPage } from './page';
import { registerScanMenus, scanWith } from './scan-entry';
import { lastTab, type MarketId, type TabId } from './tabs';

let page: MarketsPage | null = null;
/** A chart was opened from a list of the page: on a phone Back leads to the list again. */
let way = false;
let wanted: { tab: TabId; market?: MarketId } | null = null;

async function open(tab: TabId, market?: MarketId): Promise<void> {
  wanted = { tab, market };
  const [{ MarketsPage }] = await Promise.all([import('./page'), import('./offers').then((m) => m.offers.load())]);
  // Closed, or signed out, while the code was on its way.
  const host = document.querySelector<HTMLElement>('.shell');
  if (!wanted || !host) return;
  page ??= new MarketsPage(host, () => close());
  page.show(wanted.tab, wanted.market);
  way = false;
  // On a phone the panel it was opened from would lie over it.
  panels.uncover();
  lastTab.set(wanted.tab);
  backSteps.changed();
}

function close(back = false): void {
  way = back && page !== null;
  wanted = null;
  page?.destroy();
  page = null;
  backSteps.changed();
}

/** The pages about the whole market. They cover the charts; all but these commands is loaded when one is opened. */
export function registerMarkets(): () => void {
  const off = commands.register([
    { id: 'markets.open', title: 'mkt.title', category: 'view', icon: 'globe', hidden: true, checked: () => page !== null, run: () => (page ? close() : open(lastTab.get())) },
    { id: 'markets.start', title: 'mkt.start', category: 'view', icon: 'house', run: () => open('start') },
    { id: 'markets.world', title: 'mkt.world', category: 'view', icon: 'globe', run: () => open('world') },
    { id: 'markets.screener', title: 'mkt.screener', category: 'view', icon: 'filter', run: () => open('screener', 'stocks') },
    { id: 'markets.funds', title: 'mkt.funds', category: 'view', icon: 'filter', run: () => open('screener', 'funds') },
    { id: 'markets.coins', title: 'mkt.coins', category: 'view', icon: 'filter', run: () => open('screener', 'coins') },
    { id: 'markets.pairs', title: 'mkt.pairs', category: 'view', icon: 'filter', run: () => open('screener', 'pairs') },
    { id: 'markets.pools', title: 'mkt.pools', category: 'view', icon: 'filter', run: () => open('screener', 'pools') },
    { id: 'markets.heatmap', title: 'mkt.heatmap', category: 'view', icon: 'treemap', run: () => open('heatmap') },
    { id: 'markets.movers', title: 'mkt.movers', category: 'view', icon: 'sort', run: () => open('movers') },
    { id: 'markets.pine', title: 'scan.title', category: 'view', icon: 'indicators', run: () => open('pine') },
    scanWith(() => open('pine')),
    {
      id: 'markets.view',
      title: 'mkt.title',
      category: 'view',
      hidden: true,
      run: (raw) => {
        const { tab, market } = (raw ?? {}) as { tab?: TabId; market?: MarketId };
        return open(tab ?? lastTab.get(), market);
      },
    },
    { id: 'markets.list', title: 'mkt.wide', category: 'view', icon: 'table', run: () => open('list') },
    { id: 'markets.close', title: 'mkt.close', category: 'view', icon: 'x', when: () => page !== null, run: (raw) => close((raw as { back?: boolean } | undefined)?.back) },
  ]);
  const menu = contextMenus.register('watchlist.header', (x) => [{ id: 'view', order: 50, items: [!(x.data as { lists?: boolean } | undefined)?.lists && { command: 'markets.list' }] }]);
  const offMenus = registerScanMenus();
  const offBack = [
    backSteps.add({ order: 2, depth: () => (page ? 1 : 0), close: () => close() }),
    // After all that was opened on the chart since
    backSteps.add({ order: -2, depth: () => (way && !page ? 1 : 0), close: () => void open(lastTab.get()) }),
  ];
  return () => {
    close();
    offBack.forEach((f) => f());
    offMenus();
    menu();
    off();
  };
}
