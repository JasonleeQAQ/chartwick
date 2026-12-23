import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { writeText } from '../../ui/clipboard';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import { nameOf } from '../economy/look';
import { toCsv, toTabs } from '../paper/csv';
import { hasYields, MARKETS, yieldsOf } from './countries';
import { PAIRS, RANGES } from './model';

export type Which = 'curve' | 'spread';
export interface Sheet {
  name: string;
  head: string[];
  rows: string[][];
}
export interface Arg {
  which?: Which;
  pair?: number;
  years?: number;
}
/** What the menus need of the page */
export interface Page {
  pair(): number;
  setPair(i: number): void;
  /** The pairs both countries have, by their place in PAIRS */
  pairs(): number[];
  pairName(i: number): string;
  years(): number;
  setYears(n: number): void;
  rangeName(n: number): string;
  day(): string;
  setDay(date: string): void;
  sheet(which: Which): Sheet;
  image(which: Which): HTMLCanvasElement;
}
const read = (raw: unknown): Arg => (raw ?? {}) as Arg;
const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

export function registerYieldsMenus(page: Page): () => void {
  const hidden = { category: 'view', hidden: true } as const;
  const sheet = (raw: unknown): Sheet => page.sheet(read(raw).which ?? 'curve');
  const has = (raw: unknown): boolean => sheet(raw).rows.length > 0;
  const list: Command[] = [
    { ...hidden, id: 'yields.pair', title: 'yld.pair', checked: (raw) => read(raw).pair === page.pair(), run: (raw) => page.setPair(read(raw).pair ?? 0) },
    { ...hidden, id: 'yields.range', title: 'yld.range', checked: (raw) => read(raw).years === page.years(), run: (raw) => page.setYears(read(raw).years ?? 0) },
    { ...hidden, id: 'yields.of', title: 'yld.country', checked: (raw) => yieldsOf.get().country === raw, run: (raw) => hasYields(String(raw)) && yieldsOf.set({ country: raw as never }) },
    { ...hidden, id: 'yields.with', title: 'yld.with', checked: (raw) => yieldsOf.get().with === raw, run: (raw) => yieldsOf.set({ with: hasYields(String(raw)) ? (raw as never) : '' }) },
    { ...hidden, id: 'yields.clear', title: 'yld.pick.clear', icon: 'x', when: () => page.day() !== '', run: () => page.setDay('') },
    { ...hidden, id: 'yields.copy', title: 'yld.copy', icon: 'copy', when: has, run: async (raw) => {
      const v = sheet(raw);
      await writeText([v.head, ...v.rows].map(toTabs).join('\n'));
      toast({ title: t('yld.copied'), timeout: 2000 });
    } },
    { ...hidden, id: 'yields.export', title: 'yld.export', icon: 'download', when: has, run: (raw) => {
      const v = sheet(raw);
      saveFile(`${v.name}.csv`, new Blob([toCsv(v.head, v.rows)], { type: 'text/csv;charset=utf-8' }));
    } },
    { ...hidden, id: 'yields.picture', title: 'yld.picture', icon: 'camera', when: has, run: async (raw) => {
      const which = read(raw).which ?? 'curve';
      const blob = await new Promise<Blob | null>((ok) => page.image(which).toBlob(ok, 'image/png'));
      if (blob) saveFile(`${sheet(raw).name}.png`, blob);
    } },
  ];
  const off = [
    commands.register(list),
    contextMenus.register('yields.chart', (x) => {
      const { which } = x.data as { which: Which };
      const v = yieldsOf.get();
      return [
        { id: 'look', order: 20, items: [
          { label: 'yld.country', icon: 'globe', submenu: MARKETS.map((c) => cmd('yields.of', c, { label: nameOf(c), icon: '' })) },
          { label: 'yld.with', icon: 'compare', submenu: ['', ...MARKETS.filter((c) => c !== v.country)].map((c) => cmd('yields.with', c, { label: c ? nameOf(c) : 'yld.with.none', icon: '' })) },
          ...(which === 'curve' ? [cmd('yields.clear')] : [
            { label: 'yld.pair', icon: 'indicators', submenu: page.pairs().map((i) => cmd('yields.pair', { pair: i }, { label: page.pairName(i) })) },
            { label: 'yld.range', icon: 'calendar', submenu: RANGES.map((n) => cmd('yields.range', { years: n }, { label: page.rangeName(n) })) },
          ]),
        ] },
        { id: 'open', order: 40, items: [v.country, v.with].filter(Boolean).map((c) => cmd('economy.country', c, { label: 'yld.figures', vars: { name: nameOf(c) } })) },
        { id: 'edit', order: 50, items: [cmd('yields.copy', { which })] },
        { id: 'file', order: 80, items: [cmd('yields.export', { which }), cmd('yields.picture', { which }), { command: 'markets.refresh' }] },
      ];
    }),
  ];
  return () => off.forEach((f) => f());
}
/** Stands after the pairs of terms: the ten-year yield of one country less that of the other */
export const BETWEEN = PAIRS.length;
