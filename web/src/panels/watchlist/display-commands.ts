import { argOf, charts } from '../../chart/host';
import type { Command } from '../../core/commands';
import { t } from '../../core/i18n';
import { prefs } from '../../core/store';
import { confirmDialog } from '../../ui/dialog';
import { GROUPS, type Group } from './arrange';
import { ordering, type OrderKey } from './display';
import './display-messages';
import { colourOfSymbol, edits, lastColour } from './edits';
import { picked } from './picked';
import { FLAGS, type Colour, type Flags } from './service';
import { viewSettings, type ColumnId, type Part } from './settings';
import { watchView } from './view';

interface DisplayArg {
  symbol: string;
  symbols: string[];
  colour: Colour;
  column: ColumnId;
  part: Part;
  group: Group;
  key: OrderKey;
}
const read = (raw: unknown): Partial<DisplayArg> => argOf<DisplayArg>(raw) as Partial<DisplayArg>;

/** Those named; else, with the keyboard in the list, its chosen rows or the one it is on; else the chart's. */
function meant(raw: unknown): string[] {
  const { symbol, symbols } = read(raw);
  if (symbols) return symbols;
  if (symbol) return [symbol];
  const row = document.activeElement?.closest<HTMLElement>('.wl-row')?.dataset.symbol;
  if (row !== undefined && watchView.get()?.rows.el.contains(document.activeElement)) return picked.size > 0 ? picked.list() : [row];
  const c = charts.active()?.symbol;
  return c ? [c] : [];
}
const flags = (): Flags => prefs.get<Flags>(FLAGS, {});

export const displayCommands: Command[] = [
  {
    id: 'watchlist.flag',
    title: 'watch.flag',
    category: 'panel',
    icon: 'flag',
    when: (raw) => meant(raw).length > 0,
    checked: (raw) => {
      const { colour } = read(raw);
      const all = meant(raw);
      return all.length > 0 && all.every((s) => (colour ? colourOfSymbol(s) === colour : colourOfSymbol(s) !== undefined));
    },
    // The colour they have already is taken away; without a colour it is the one given last.
    run: (raw) => {
      const { colour } = read(raw);
      const all = meant(raw);
      if (all.length === 0) return;
      const has = all.every((s) => (colour ? colourOfSymbol(s) === colour : colourOfSymbol(s) !== undefined));
      edits.flag(all, has ? null : (colour ?? lastColour()));
    },
  },
  {
    id: 'watchlist.unflagAll',
    title: 'watch.unflagAll',
    category: 'panel',
    icon: 'flag-off',
    when: () => Object.values(flags()).some((l) => l.length > 0),
    run: async () => {
      const n = Object.values(flags()).reduce((sum, l) => sum + l.length, 0);
      const ok = await confirmDialog({ title: t('watch.unflagAll').replace('…', ''), message: t('watch.unflagAll.ask', { n }), confirm: t('watch.unflagAll.do'), danger: true });
      if (ok) edits.unflagAll();
    },
  },
  {
    id: 'watchlist.column',
    title: 'watch.columns',
    category: 'panel',
    hidden: true,
    checked: (raw) => viewSettings.get().cols.some((c) => c === read(raw).column),
    run: (raw) => {
      const { column } = read(raw);
      if (!column) return;
      const { cols } = viewSettings.get();
      viewSettings.set({ cols: cols.includes(column) ? cols.filter((c) => c !== column) : [...cols, column] });
      if (ordering.get()?.key === column) ordering.reset();
    },
  },
  {
    id: 'watchlist.widths',
    title: 'watch.widths',
    category: 'panel',
    icon: 'undo',
    when: () => Object.keys(viewSettings.get().widths).length > 0,
    run: () => viewSettings.set({ widths: {} }),
  },
  {
    id: 'watchlist.table',
    title: 'watch.table',
    category: 'panel',
    icon: 'table',
    checked: () => viewSettings.get().table,
    run: () => viewSettings.set({ table: !viewSettings.get().table }),
  },
  {
    id: 'watchlist.part',
    title: 'watch.parts',
    category: 'panel',
    hidden: true,
    checked: (raw) => viewSettings.parts().some((p) => p === read(raw).part),
    run: (raw) => {
      const { part } = read(raw);
      if (part) viewSettings.toggle(part);
    },
  },
  {
    id: 'watchlist.group',
    title: 'watch.group',
    category: 'panel',
    hidden: true,
    checked: (raw) => viewSettings.get().group === read(raw).group,
    run: (raw) => {
      const group = GROUPS.find((g) => g === read(raw).group);
      if (group) viewSettings.set({ group });
    },
  },
  {
    id: 'watchlist.order',
    title: 'watch.order',
    category: 'panel',
    hidden: true,
    checked: (raw) => ordering.get()?.key === read(raw).key,
    run: (raw) => {
      const { key } = read(raw);
      if (key) ordering.next(key);
    },
  },
  {
    id: 'watchlist.order.reset',
    title: 'watch.order.reset',
    category: 'panel',
    icon: 'undo',
    when: () => ordering.get() !== null,
    run: () => ordering.reset(),
  },
];
