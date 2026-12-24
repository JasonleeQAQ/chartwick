import type { Command } from '../../core/commands';
import type { ContextEntry } from '../../core/contextmenu';
import { deepEqual } from '../../core/equal';
import { t } from '../../core/i18n';
import { prefs } from '../../core/store';
import { confirmDialog, promptDialog } from '../../ui/dialog';
import { toast } from '../../ui/toast';
import './column-messages';
import { market } from './market';
import { readScreen, type ColumnId } from './model';
import { marketKey, screen } from './state';

/** Columns the user has given a name; each market has its own, the same on every device. */
export interface OwnSet {
  name: string;
  cols: ColumnId[];
}
const MOST = 30;
const LONGEST = 40;

/** What is stored may come from another version. */
export function readOwnSets(raw: unknown): OwnSet[] {
  const out: OwnSet[] = [];
  for (const x of Array.isArray(raw) ? (raw as Array<Partial<OwnSet> | null>) : []) {
    if (typeof x?.name !== 'string' || x.name === '' || !Array.isArray(x.cols) || out.some((s) => s.name === x.name)) continue;
    const { cols } = readScreen({ cols: x.cols }, market.now);
    // None that this version knows: the columns of the market would stand in for them.
    if ((x.cols as unknown[]).some((c) => cols.includes(c as ColumnId))) out.push({ name: x.name.slice(0, LONGEST), cols });
  }
  return out.slice(0, MOST);
}

export const ownSets = {
  list: (): OwnSet[] => readOwnSets(prefs.get<unknown>(marketKey('colsets'), [])),
  put: (all: OwnSet[]): void => prefs.set(marketKey('colsets'), all),
  /** The one whose columns are shown */
  shown: (): OwnSet | undefined => ownSets.list().find((s) => deepEqual(s.cols, screen.get().cols)),
};

const named = (raw: unknown): OwnSet | undefined => ownSets.list().find((s) => s.name === (raw as { name?: string } | undefined)?.name);
const ask = async (title: string, value = ''): Promise<string> => ((await promptDialog({ title, label: t('mkt.own.name'), value, confirm: t('common.save') })) ?? '').trim().slice(0, LONGEST);

export const ownSetCommands = (): Command[] => {
  const hidden = { category: 'view', hidden: true } as const;
  return [
    {
      ...hidden,
      id: 'markets.saveColumns',
      title: 'mkt.own.save',
      icon: 'save',
      // One of the same name is replaced.
      run: async (raw) => {
        const name = named(raw)?.name ?? (await ask(t('mkt.own.save').replace('…', '')));
        if (!name) return;
        const { cols } = screen.get();
        const all = ownSets.list();
        const at = all.findIndex((s) => s.name === name);
        if (at < 0 && all.length >= MOST) return void toast({ title: t('mkt.own.full', { n: MOST }) });
        ownSets.put(at < 0 ? [...all, { name, cols }] : all.map((s, i) => (i === at ? { name, cols } : s)));
        toast({ title: t('mkt.own.saved', { name }), timeout: 2000 });
      },
    },
    { ...hidden, id: 'markets.ownColumns', title: 'mkt.own', icon: 'cols', checked: (raw) => deepEqual(named(raw)?.cols, screen.get().cols), run: (raw) => { const s = named(raw); if (s) screen.set({ cols: s.cols }); } },
    {
      ...hidden,
      id: 'markets.renameColumns',
      title: 'mkt.own.rename',
      icon: 'pencil',
      when: (raw) => named(raw) !== undefined,
      run: async (raw) => {
        const s = named(raw);
        const name = s && (await ask(t('mkt.own.rename', { name: s.name }).replace('…', ''), s.name));
        if (name && name !== s.name) ownSets.put(ownSets.list().filter((x) => x.name !== name).map((x) => (x.name === s.name ? { ...x, name } : x)));
      },
    },
    {
      ...hidden,
      id: 'markets.deleteColumns',
      title: 'mkt.own.delete',
      icon: 'trash',
      when: (raw) => named(raw) !== undefined,
      run: async (raw) => {
        const s = named(raw);
        if (s && (await confirmDialog({ title: t('mkt.own.delete', { name: s.name }), message: t('mkt.own.delete.ask', { name: s.name }), confirm: t('common.delete'), danger: true }))) ownSets.put(ownSets.list().filter((x) => x.name !== s.name));
      },
    },
  ];
};

/** For the menu of a head: the sets, and what can be done with each */
export function ownSetEntries(): ContextEntry {
  const all = ownSets.list();
  return {
    label: 'mkt.own',
    icon: 'cols',
    submenu: [
      { command: 'markets.saveColumns' },
      ...all.map(({ name }): ContextEntry => ({ command: 'markets.ownColumns', arg: { name }, label: name, icon: '' })),
      ...(all.length > 0 ? ['separator' as const] : []),
      ...all.map(({ name }): ContextEntry => ({
        label: name,
        icon: 'pencil',
        submenu: [
          { command: 'markets.saveColumns', arg: { name }, label: t('mkt.own.update', { name }) },
          { command: 'markets.renameColumns', arg: { name }, label: t('mkt.own.rename', { name }) },
          { command: 'markets.deleteColumns', arg: { name }, label: t('mkt.own.delete', { name }), danger: true },
        ],
      })),
    ],
  };
}
