import { type Command, commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { writeText } from '../../ui/clipboard';
import { openAdd, openScreens } from './bar';
import { hasChart } from './coins';
import { market } from './market';
import type { View } from './page';
import { refreshes } from './refreshes';
import { recent, screens } from './screens';
import { barHidden, heat, screen } from './state';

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
  /** The bar must be there for a menu to hang on. */
  const shownBar = (pill: string): HTMLElement | null => {
    if (barHidden.get()) barHidden.set(false);
    return at(pill);
  };
  return [
    { ...hidden, id: 'markets.addCondition', title: 'mkt.condition', icon: 'plus', keys: ['Shift+F'], keysFirst: true, when: onScreener, run: () => { const el = shownBar('add'); if (el) openAdd(el); } },
    { ...hidden, id: 'markets.screens', title: 'mkt.screens', icon: 'folder', keys: ['.'], keysFirst: true, when: onScreener, run: () => { const el = shownBar('screens'); if (el) openScreens(el); } },
    { ...hidden, id: 'markets.newScreen', title: 'mkt.screen.new', icon: 'plus', keys: ['Shift+N'], keysFirst: true, when: onScreener, run: () => screen.set(market.now.empty) },
    {
      ...hidden,
      id: 'markets.copyScreen',
      title: 'mkt.screen.copy',
      icon: 'copy',
      run: async (raw) => {
        const d = screens.get(read(raw).id ?? '');
        if (d) await screens.save(freeName(d.data.name), d.data.screen);
      },
    },
    { ...hidden, id: 'markets.bar', title: 'mkt.bar', icon: 'filter', checked: () => !barHidden.get(), when: onScreener, run: () => barHidden.set(!barHidden.get()) },
    {
      ...hidden,
      id: 'markets.asHeatmap',
      title: 'mkt.asHeatmap',
      icon: 'treemap',
      when: onScreener,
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
