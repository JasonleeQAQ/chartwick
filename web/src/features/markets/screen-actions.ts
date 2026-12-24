import { type Command, commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { panels } from '../../panels/registry';
import { writeText } from '../../ui/clipboard';
import { toast } from '../../ui/toast';
import { desk } from '../portfolio/current';
import { autoSaveCommand } from './autosave';
import { openAdd, openScreens } from './bar';
import { hasChart } from './coins';
import { market } from './market';
import type { View } from './page';
import { refreshes } from './refreshes';
import { pinCommands } from './pins';
import { openedAs, recent, screens } from './screens';
import { isTableOnly } from './tabs';
import { barHidden, heat, screen } from './state';
import { displayCommands } from './display';
import { paramCommands } from './params-menu';
import { ownSetCommands } from './column-sets';
import { chartCommands } from './tiles';

interface Arg {
  symbols?: string[];
  id?: string;
  /** Seconds between two questions, 0 for never */
  seconds?: number;
}
const read = (raw: unknown): Arg => (raw ?? {}) as Arg;

/** Commands about whole screens and about several rows; registered as long as the page is there. */
export const screenCommands = (view: () => View | null): Command[] => {
  const hidden = { category: 'view', hidden: true } as const;
  const at = (pill: string): HTMLElement | null => view()?.el.querySelector<HTMLElement>(`[data-pill="${pill}"]`) ?? null;
  const onScreener = (): boolean => view()?.el.querySelector('.mk-grid') !== null && view() !== null;
  /** The panel has no room for small charts, and a button of its own for the bar. */
  const onPage = (): boolean => onScreener() && !view()?.side;
  /** The bar must be there for a menu to hang on. */
  const shownBar = (pill: string): HTMLElement | null => {
    const side = view()?.side;
    if (side) {
      side.showBar();
      return at(pill);
    }
    if (barHidden.get()) barHidden.set(false);
    return at(pill);
  };
  return [
    ...chartCommands(onPage),
    ...displayCommands(),
    ...paramCommands(),
    ...ownSetCommands(),
    ...pinCommands(),
    autoSaveCommand,
    { ...hidden, id: 'markets.addCondition', title: 'mkt.condition', icon: 'plus', keys: ['Shift+F'], keysFirst: true, when: onScreener, run: () => { const el = shownBar('add'); if (el) openAdd(el); } },
    { ...hidden, id: 'markets.screens', title: 'mkt.screens', icon: 'folder', keys: ['.'], keysFirst: true, when: onScreener, run: () => { const el = shownBar('screens'); if (el) openScreens(el); } },
    { ...hidden, id: 'markets.newScreen', title: 'mkt.screen.new', icon: 'plus', keys: ['Shift+N'], keysFirst: true, when: onScreener, run: () => screen.open(market.now.empty, '') },
    {
      ...hidden,
      id: 'markets.save',
      title: 'mkt.screen.saveNow',
      icon: 'save',
      keys: ['Mod+S'],
      keysFirst: true,
      when: onScreener,
      // What has no name yet is asked for one.
      run: async () => {
        const { own } = openedAs();
        if (!own) return commands.run('markets.saveScreen');
        await screens.replace(own.id, screen.get());
        toast({ title: t('mkt.screen.saved', { name: own.data.name }), timeout: 2000 });
      },
    },
    // Without a step they do nothing here: the page covers the chart, whose last change must not go unseen. The portfolios have their own.
    { ...hidden, id: 'markets.undo', title: 'cmd.undo', icon: 'undo', keys: ['Mod+Z'], keysFirst: true, keysWhen: () => desk() === null, when: () => view() !== null, run: () => { if (onScreener()) screen.undo(); } },
    { ...hidden, id: 'markets.redo', title: 'cmd.redo', icon: 'redo', keys: ['Mod+Y', 'Mod+Shift+Z'], keysFirst: true, keysWhen: () => desk() === null, when: () => view() !== null, run: () => { if (onScreener()) screen.redo(); } },
    {
      ...hidden,
      id: 'markets.copyScreen',
      title: 'mkt.screen.copy',
      icon: 'copy',
      when: (raw) => read(raw).id !== undefined || openedAs().own !== undefined,
      // Of the open one as it stands, and the copy is open then.
      run: async (raw) => {
        const { id } = read(raw);
        const d = id === undefined ? openedAs().own : screens.get(id);
        if (!d) return;
        const copy = await screens.save(freeName(d.data.name), id === undefined ? screen.get() : d.data.screen);
        if (id === undefined) screen.named(copy);
      },
    },
    {
      ...hidden,
      id: 'markets.alertScreen',
      title: 'mkt.screen.alert',
      category: 'alert',
      icon: 'alarm',
      when: (raw) => read(raw).id !== undefined || onScreener(),
      // The server looks at what is saved: what is not saved as it stands is saved first.
      run: async (raw) => {
        let { id } = read(raw);
        if (id === undefined) {
          if (!openedAs().own || openedAs().changed) await commands.start('markets.saveScreen');
          const { own, changed } = openedAs();
          if (!own || changed) return;
          id = own.id;
        }
        await screens.ready(id);
        await commands.start('alert.create', { event: { kind: 'enters', flow: id } });
      },
    },
    { ...hidden, id: 'markets.bar', title: 'mkt.bar', icon: 'filter', keys: ['Shift+H'], keysFirst: true, checked: () => !barHidden.get(), when: onPage, run: () => barHidden.set(!barHidden.get()) },
    {
      ...hidden,
      id: 'markets.asHeatmap',
      title: 'mkt.asHeatmap',
      icon: 'treemap',
      when: () => onScreener() && !isTableOnly(market.id),
      run: () => {
        heat.set({ set: 'screen', only: '' });
        commands.run('markets.view', { tab: 'heatmap' });
      },
    },
    { ...hidden, id: 'markets.every', title: 'mkt.every', checked: (raw) => refreshes.get() === read(raw).seconds, run: (raw) => { refreshes.set(read(raw).seconds ?? 60); view()?.refresh(); } },
    {
      ...hidden,
      id: 'markets.compareAll',
      title: 'watch.compare',
      icon: 'compare',
      when: (raw) => commands.enabled('watchlist.compare', { symbols: read(raw).symbols }),
      run: (raw) => {
        commands.run('watchlist.compare', { symbols: read(raw).symbols });
        commands.run('markets.close');
      },
    },
    { ...hidden, id: 'markets.beside', title: 'mkt.beside', icon: 'panes', when: onPage, run: () => { panels.open('screen'); commands.run('markets.close'); } },
    { ...hidden, id: 'markets.copySymbols', title: 'mkt.copyList', icon: 'copy', run: (raw) => writeText((read(raw).symbols ?? []).filter(hasChart).join('\n')) },
    { ...hidden, id: 'markets.forgetRecent', title: 'mkt.screens.forget', icon: 'x', when: () => recent.list().length > 0, run: () => recent.clear() },
  ];
};

function freeName(name: string): string {
  const has = new Set(screens.list().map((d) => d.data.name));
  let n = 2;
  while (has.has(`${name} (${n})`)) n++;
  return t('mkt.screen.copyName', { name, n }).slice(0, 64);
}
