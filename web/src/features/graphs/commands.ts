import { commands } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuContext } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { closeAllOverlays } from '../../ui/overlay';
import { toast } from '../../ui/toast';
import './messages';

interface Arg {
  symbols: string[];
  /** Ids of figures, or the names the script "financials" has for them */
  figures?: string[];
}
const reports = (symbols: readonly string[]): string[] => symbols.filter((s) => s.startsWith('US:'));

/** Puts companies, and figures of them, beside those that are there, and shows the page. */
async function add(raw: unknown): Promise<void> {
  const { symbols, figures = [] } = raw as Arg;
  const [{ graphs, MOST, withEntry }, { FIGURES }] = await Promise.all([import('./state'), import('../../indicators/figures')]);
  const now = graphs.get();
  const wanted = reports(symbols);
  // The company that stands there as long as nobody has chosen one makes room.
  const chosen = graphs.chosen() ? now.symbols : [];
  const next = wanted.reduce(withEntry, chosen);
  const ids = figures.flatMap((x) => FIGURES.find((f) => f.id === x || f.option === x)?.id ?? []);
  const all = ids.reduce(withEntry, now.figures);
  graphs.set({ symbols: next, figures: all });
  if (wanted.some((s) => !next.some((e) => e.id === s))) toast({ title: t('gr.full', { n: MOST }), timeout: 4000 });
  else if (ids.some((id) => !all.some((e) => e.id === id))) toast({ title: t('gr.full.figures', { n: MOST }), timeout: 4000 });
  // The large view of the details would lie above the page.
  closeAllOverlays();
  await commands.run('markets.view', { tab: 'graphs' });
}

const entry = (symbols: readonly string[], figures?: string[]): ContextEntry | false => {
  const list = reports(symbols);
  return list.length > 0 && { command: 'graphs.add', arg: { symbols: list, figures }, ...(list.length > 1 ? { label: 'gr.addMany', vars: { n: list.length } } : {}) };
};
/** What the menus of other places are about */
interface Data {
  symbol?: string;
  row?: { symbol?: string } | string;
  symbols?: string[];
  item?: Partial<Record<'plots' | 'compare', Array<{ inputs?: Record<string, string> }>>>;
}
function about(x: MenuContext): ContextEntry | false {
  const d = (x.data ?? {}) as Data;
  if (x.target === 'legend.symbol') return entry(x.chart ? [x.chart.symbol] : []);
  if (x.target === 'watchlist.rows') return entry(x.ids ?? []);
  const symbol = d.symbol ?? (typeof d.row === 'object' ? d.row.symbol : undefined);
  const figures = (d.item?.plots ?? d.item?.compare ?? []).flatMap((p) => p.inputs?.Item ?? []);
  // Of the details only what the reports say
  if (x.target === 'details.block' && figures.length === 0) return false;
  return entry(symbol ? [symbol] : [], figures);
}

/** The page itself is loaded when it is opened. */
export function registerGraphs(): () => void {
  const off = [
    commands.register([
      { id: 'markets.graphs', title: 'mkt.graphs', category: 'view', icon: 'graphs', run: () => commands.run('markets.view', { tab: 'graphs' }) },
      { id: 'graphs.add', title: 'gr.add', category: 'view', icon: 'graphs', hidden: true, run: add },
    ]),
    contextMenus.register(['legend.symbol', 'watchlist.row', 'watchlist.rows', 'watchTable.row', 'markets.stock', 'calendar.company', 'details.block'], (x) => {
      const e = about(x);
      return e ? [{ id: 'alert', order: 30, items: [e] }] : [];
    }),
  ];
  return () => off.forEach((f) => f());
}
