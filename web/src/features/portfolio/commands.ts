import { charts } from '../../chart/host';
import { registerChartPlugin } from '../../chart/plugins';
import { commands } from '../../core/commands';
import { contextMenus, type MenuContext } from '../../core/contextmenu';
import { prefs } from '../../core/store';
import { wallClock } from '../../core/time';
import { unsent } from '../../core/unsent';
import { ends } from './ends';
import './messages';
import { MarksLoader, MARKS } from './marks-loader';

/** What is known of a new entry where it is asked for */
export interface NewEntry {
  symbol?: string;
  price?: number;
  /** 2025-03-14 */
  date?: string;
}

/** What the menus of other places are about */
interface Data {
  symbol?: string;
  row?: { symbol?: string } | string;
  id?: string;
}
function entryOf(x: MenuContext): NewEntry | null {
  const d = (x.data ?? {}) as Data;
  if (x.target === 'chart.empty' || x.target === 'chart.series' || x.target === 'legend.symbol') {
    const c = x.chart;
    if (!c) return null;
    // The day of the exchange; there is nothing to enter for one that has not been.
    const at = x.time === undefined || x.time * 1000 > Date.now() ? null : wallClock(x.time, c.info?.timezone ?? c.zone()).toISOString().slice(0, 10);
    return { symbol: c.symbol, ...(at ? { date: at } : {}), ...(at && x.price !== undefined ? { price: x.price } : {}) };
  }
  const symbol = d.symbol ?? (typeof d.row === 'object' ? d.row.symbol : undefined) ?? x.ids?.[0];
  return symbol ? { symbol } : null;
}

/** The page, the forms and the marks are loaded when they are wanted. */
export function registerPortfolio(): () => void {
  const off = [
    commands.register([
      { id: 'markets.portfolio', title: 'mkt.portfolio', category: 'view', icon: 'portfolio', run: () => commands.run('markets.view', { tab: 'portfolio' }) },
      {
        id: 'portfolio.add',
        title: 'pf.add',
        category: 'view',
        icon: 'portfolio',
        run: async (raw) => (await import('./actions')).addEntry((raw as NewEntry | undefined) ?? { symbol: charts.active()?.symbol }),
      },
      { id: 'portfolio.marks', title: 'pf.marks', category: 'view', icon: 'portfolio', checked: () => prefs.get(MARKS, false), run: () => prefs.set(MARKS, !prefs.get(MARKS, false)) },
      { id: 'portfolio.fromPaper', title: 'pf.fromPaper', category: 'view', icon: 'portfolio', hidden: true, run: async (raw) => (await import('./from-paper')).fromPaper((raw as { account?: string; portfolio?: string } | undefined) ?? {}) },
    ]),
    contextMenus.register(['chart.empty', 'chart.series', 'legend.symbol', 'watchlist.row', 'watchTable.row', 'markets.stock'], (x) => {
      const arg = entryOf(x);
      const chart = x.target.startsWith('chart.') || x.target === 'legend.symbol';
      return [
        { id: 'alert', order: 30, items: [arg && { command: 'portfolio.add', arg }] },
        ...(chart ? [{ id: 'look', order: 60, items: [{ command: 'portfolio.marks', toggle: true }] }] : []),
      ];
    }),
    contextMenus.register('paper.account', (x) => [{ id: 'file', order: 80, items: [{ command: 'portfolio.fromPaper', arg: { account: (x.data as Data | undefined)?.id } }] }]),
    // Without anything left there is nothing to load for it.
    unsent.register(async () => (unsent.any() || ends.size > 0 ? (await import('./store')).portfolios.saved() : undefined)),
    // Its connections end with the session.
    () => ends.forEach((f) => f()),
  ];
  return () => off.forEach((f) => f());
}

export const addPortfolioPlugins = (): void => registerChartPlugin(() => new MarksLoader());
