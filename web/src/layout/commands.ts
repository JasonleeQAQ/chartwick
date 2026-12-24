import { copyText } from '../chart/commands';
import { argOf, chartOf } from '../chart/host';
import { shortSymbol } from '../core/format';
import { commands, type Command } from '../core/commands';
import { docs } from '../core/docs';
import { contextMenus, type ContextEntry, type MenuContext } from '../core/contextmenu';
import { t } from '../core/i18n';
import { store } from '../core/store';
import { confirmDialog, promptDialog } from '../ui/dialog';
import { toast } from '../ui/toast';
import { canGrow, closeCell, copyCell, copyOf, evenSizes, moveCell, openInNewCell, removeLayout, renameLayout, setArrangement, setGroup, setSync } from './edits';
import { favorites } from './favorites';
import { GROUPS, isGroup, type GroupId } from './groups';
import { SYNC_KEYS, defaultLayout } from './model';
import { mayLeave } from './leave';
import { chartLink, layoutLink, workspace } from './workspace';
import './menu-messages';

interface LayoutArg {
  id?: string;
  dir?: -1 | 1;
  /** Number of a cell */
  to?: number;
  group?: GroupId | null;
}

const idOf = (arg: unknown): string => argOf<LayoutArg>(arg).id ?? workspace.id;
const askName = (title: string, value: string): Promise<string | null> =>
  promptDialog({ title: t(title).replace('…', ''), label: t('layout.name'), value });

/** Tab goes on to the next button, unless a chart or nothing has the focus. */
const onCharts = (): boolean => {
  const el = document.activeElement;
  return el === null || el === document.body || el.matches('.chart-root');
};

/** One chart opened by a link belongs to no layout. */
const stored = (arg: unknown): boolean => idOf(arg) !== '';

const list: Command[] = [
  {
    id: 'layout.new',
    title: 'layout.new',
    category: 'layout',
    icon: 'plus',
    run: async () => {
      const name = await askName('layout.new', '');
      if (!name || !(await mayLeave())) return;
      const c = workspace.active();
      await workspace.create(defaultLayout(name, c ? { symbol: c.symbol, tf: c.tf } : undefined));
    },
  },
  {
    id: 'layout.list',
    title: 'layout.menu',
    category: 'layout',
    icon: 'folder',
    keys: ['.'],
    run: async () => {
      const { openLayouts } = await import('./picker');
      const at = document.querySelector<HTMLElement>('[data-open="layouts"]');
      openLayouts(at?.offsetParent ? at : (document.querySelector<HTMLElement>('.topbar') ?? workspace.el));
    },
  },
  {
    id: 'layout.save',
    title: 'layout.save',
    category: 'layout',
    icon: 'save',
    keys: ['Mod+S'],
    run: async () => {
      if (workspace.loose) return commands.run('layout.saveAs');
      const saved = workspace.store();
      await docs.flush();
      if (await saved) toast({ title: t('layout.save.done', { name: workspace.name }), timeout: 2000 });
    },
  },
  {
    id: 'layout.saveAs',
    title: 'layout.saveAs',
    category: 'layout',
    icon: 'save',
    run: async () => {
      const now = workspace.loose ? shortSymbol(workspace.active()?.symbol ?? '') : t('layout.copyName', { name: workspace.name });
      const name = await askName('layout.saveAs', now);
      if (!name) return;
      // A chart that belongs to no layout shows the drawings its symbol has in the layout that was open.
      const arg = workspace.loose ? { from: store.get().activeLayout, symbol: workspace.active()?.symbol } : { from: workspace.id };
      const to = await workspace.create(copyOf(workspace.id, name));
      commands.run('drawing.copyLayout', { ...arg, to });
    },
  },
  {
    id: 'layout.clone',
    title: 'layout.clone',
    category: 'layout',
    icon: 'copy',
    hidden: true,
    when: stored,
    run: async (arg) => {
      const id = idOf(arg);
      const name = await askName('layout.clone', t('layout.copyName', { name: workspace.nameOf(id) }));
      // A copy of the open one takes the changes along.
      if (!name || (id !== workspace.id && !(await mayLeave()))) return;
      const to = await workspace.create(copyOf(id, name));
      commands.run('drawing.copyLayout', { from: id, to });
    },
  },
  {
    id: 'layout.rename',
    title: 'layout.rename',
    category: 'layout',
    icon: 'pencil',
    when: stored,
    run: async (arg) => {
      const id = idOf(arg);
      const name = await askName('layout.rename', workspace.nameOf(id));
      if (name) await renameLayout(id, name);
    },
  },
  {
    id: 'layout.delete',
    title: 'layout.delete',
    category: 'layout',
    icon: 'trash',
    when: (arg) => stored(arg) && workspace.list().length > 1,
    run: async (arg) => {
      const id = idOf(arg);
      const ok = await confirmDialog({
        title: t('layout.delete').replace('…', ''),
        message: t('layout.delete.confirm', { name: workspace.nameOf(id) }),
        confirm: t('common.delete'),
        danger: true,
      });
      if (ok) await removeLayout(id);
    },
  },
  {
    id: 'layout.open',
    title: 'layout.open',
    category: 'layout',
    hidden: true,
    checked: (arg) => idOf(arg) === workspace.id,
    run: async (arg) => {
      if (idOf(arg) !== workspace.id && (await mayLeave())) workspace.open(idOf(arg));
    },
  },
  {
    id: 'layout.autosave',
    title: 'layout.autosave',
    category: 'layout',
    when: () => !workspace.loose,
    checked: () => workspace.autosave,
    run: () => {
      workspace.autosave = !workspace.autosave;
    },
  },
  {
    id: 'layout.favorite',
    title: 'layout.star',
    category: 'layout',
    icon: 'star',
    hidden: true,
    when: stored,
    checked: (arg) => favorites.has(idOf(arg)),
    run: (arg) => favorites.toggle(idOf(arg)),
  },
  {
    id: 'layout.grid',
    title: 'layout.arrangement',
    category: 'layout',
    hidden: true,
    checked: (arg) => idOf(arg) === workspace.arrangement,
    run: (arg) => setArrangement(idOf(arg)),
  },
  {
    id: 'layout.maximise',
    title: 'layout.maximise',
    category: 'layout',
    icon: 'maximize',
    keys: ['Alt+Enter'],
    when: () => workspace.count > 1,
    checked: () => workspace.maximised,
    run: (arg) => workspace.maximise(undefined, chartOf(arg) ?? undefined),
  },
  { id: 'layout.nextCell', title: 'layout.nextCell', category: 'layout', keys: ['Tab'], keysWhen: onCharts, when: () => workspace.count > 1, run: () => workspace.step(1) },
  { id: 'layout.prevCell', title: 'layout.prevCell', category: 'layout', keys: ['Shift+Tab'], keysWhen: onCharts, when: () => workspace.count > 1, run: () => workspace.step(-1) },
  {
    id: 'layout.openInNewCell',
    title: 'layout.newCell',
    category: 'layout',
    icon: 'layout',
    hidden: true,
    when: () => canGrow(),
    run: (arg) => openInNewCell(argOf(arg).symbol ?? workspace.active()?.symbol ?? ''),
  },
  {
    id: 'layout.openIn',
    title: 'layout.openIn',
    category: 'layout',
    hidden: true,
    when: () => workspace.count > 1,
    run: (raw) => {
      const { symbol, to } = argOf<LayoutArg>(raw);
      if (symbol && to !== undefined) workspace.openInCell(symbol, to);
    },
  },
  {
    id: 'layout.closeCell',
    title: 'layout.removeCell',
    category: 'layout',
    icon: 'x',
    when: () => workspace.count > 1,
    run: (arg) => {
      const c = chartOf(arg);
      if (c) closeCell(c);
    },
  },
  {
    id: 'layout.move',
    title: 'layout.move',
    category: 'layout',
    hidden: true,
    when: (raw) => {
      const c = chartOf(raw);
      const to = c ? workspace.indexOf(c) + (argOf<LayoutArg>(raw).dir ?? 1) : -1;
      return to >= 0 && to < workspace.count;
    },
    run: (raw) => {
      const c = chartOf(raw);
      if (c) moveCell(c, argOf<LayoutArg>(raw).dir ?? 1);
    },
  },
  {
    id: 'layout.copyTo',
    title: 'layout.copyTo',
    category: 'layout',
    hidden: true,
    run: (raw) => {
      const c = chartOf(raw);
      const to = c && copyCell(c, argOf<LayoutArg>(raw).to ?? -1);
      if (to) commands.run('drawing.copyCell', { layout: workspace.id, from: c.id, to });
    },
  },
  {
    id: 'layout.single',
    title: 'layout.single',
    category: 'layout',
    icon: 'minimize',
    when: () => workspace.count > 1,
    run: (raw) => {
      const c = chartOf(raw);
      if (c) workspace.setActive(workspace.indexOf(c));
      setArrangement('1');
    },
  },
  {
    id: 'layout.even',
    title: 'layout.even',
    category: 'layout',
    icon: 'layout',
    when: () => workspace.uneven,
    run: () => evenSizes(),
  },
  {
    id: 'layout.divider',
    title: 'layout.divider',
    category: 'layout',
    icon: 'refresh',
    hidden: true,
    when: (raw) => workspace.grid.moved((raw as { i?: number } | undefined)?.i ?? -1),
    run: (raw) => workspace.grid.reset((raw as { i: number }).i),
  },
  { id: 'layout.copyLink', title: 'layout.copyLink', category: 'layout', icon: 'link', when: stored, run: (raw) => copyText(layoutLink(idOf(raw))) },
  {
    id: 'layout.openTab',
    title: 'layout.openTab',
    category: 'layout',
    icon: 'external',
    when: stored,
    run: (raw) => {
      workspace.flush();
      window.open(layoutLink(idOf(raw)), '_blank', 'noopener');
    },
  },
  {
    id: 'symbol.openTab',
    title: 'layout.openTab',
    category: 'layout',
    icon: 'external',
    hidden: true,
    run: (raw) => {
      const c = chartOf(raw);
      window.open(chartLink(argOf(raw).symbol ?? c?.symbol ?? '', c?.tf ?? ''), '_blank', 'noopener');
    },
  },
  {
    id: 'layout.group',
    title: 'layout.group',
    category: 'layout',
    hidden: true,
    when: () => workspace.count > 1,
    checked: (raw) => {
      const c = chartOf(raw);
      return c !== null && workspace.groupOf(c) === (argOf<LayoutArg>(raw).group ?? null);
    },
    run: (raw) => {
      const c = chartOf(raw);
      const { group = null } = argOf<LayoutArg>(raw);
      if (c && (group === null || isGroup(group))) setGroup(c, group);
    },
  },
  {
    id: 'layout.reload',
    title: 'layout.reload',
    category: 'layout',
    icon: 'refresh',
    when: (arg) => chartOf(arg) !== null,
    run: (arg) => chartOf(arg)?.reload(),
  },
  ...SYNC_KEYS.map(
    (k): Command => ({
      id: `layout.sync.${k}`,
      title: `layout.sync.${k}`,
      category: 'layout',
      when: () => workspace.count > 1,
      checked: () => workspace.sync[k],
      run: () => setSync(k, !workspace.sync[k]),
    }),
  ),
];

const colorOf = (c: MenuContext['chart']): string | undefined => {
  const group = c && workspace.groupOf(c);
  return group ? GROUPS[group] : undefined;
};

const groupItems = (chart: MenuContext['chart']): ContextEntry[] => [
  { swatches: (Object.keys(GROUPS) as GroupId[]).map((group) => ({ command: 'layout.group', arg: { chart, group }, label: `layout.group.${group}`, color: GROUPS[group] })) },
  { command: 'layout.group', arg: { chart, group: null }, label: 'layout.group.none' },
];

const groupMenu = (chart: MenuContext['chart']): ContextEntry => ({
  label: 'layout.group',
  icon: 'dot',
  color: colorOf(chart),
  submenu: groupItems(chart),
});

const cellItems = (x: MenuContext): ContextEntry[] => [
  {
    command: 'layout.maximise',
    arg: { chart: x.chart },
    label: workspace.maximised ? 'layout.restore' : 'layout.maximise',
    icon: workspace.maximised ? 'minimize' : 'maximize',
    checked: undefined,
  },
  {
    label: 'layout.sync',
    icon: 'link',
    submenu: SYNC_KEYS.map((k) => ({ command: `layout.sync.${k}`, toggle: true })),
  },
  groupMenu(x.chart),
  {
    label: 'layout.move',
    icon: 'swap',
    submenu: ([-1, 1] as const).map((dir) => ({ command: 'layout.move', arg: { chart: x.chart, dir }, label: dir < 0 ? 'layout.move.prev' : 'layout.move.next' })),
  },
  {
    label: 'layout.copyTo',
    icon: 'copy',
    submenu: workspace
      .places()
      .map((p, to) => ({ p, to }))
      .filter(({ to }) => !x.chart || to !== workspace.indexOf(x.chart))
      .map(({ p, to }) => ({
        command: 'layout.copyTo',
        arg: { chart: x.chart, to },
        label: 'layout.place',
        vars: { n: to + 1, symbol: shortSymbol(p.symbol), tf: p.tf },
      })),
  },
  ...(workspace.uneven ? [{ command: 'layout.even' }] : []),
  { command: 'layout.single', arg: { chart: x.chart } },
  { command: 'layout.closeCell', arg: { chart: x.chart } },
];

export function registerLayout(): () => void {
  const stay = (ev: BeforeUnloadEvent): void => {
    if (workspace.unsaved) ev.preventDefault();
  };
  window.addEventListener('beforeunload', stay);
  const off = [
    () => window.removeEventListener('beforeunload', stay),
    commands.register(list),
    contextMenus.register('chart.empty', (x) => (workspace.count > 1 ? [{ id: 'cell', order: 65, items: cellItems(x) }] : [])),
    contextMenus.register('layout.cell', (x) => [
      {
        id: 'cell',
        order: 10,
        items: [
          { command: 'layout.reload', arg: { chart: x.chart } },
          { command: 'symbol.search', arg: { chart: x.chart }, icon: 'search' },
        ],
      },
      { id: 'arrange', order: 20, items: workspace.count > 1 ? cellItems(x) : [] },
    ]),
    contextMenus.register('layout.divider', (x) => [
      { id: 'size', order: 10, items: [{ command: 'layout.divider', arg: x.data }, { command: 'layout.even' }] },
      { id: 'sync', order: 20, items: [{ label: 'layout.sync', icon: 'link', submenu: SYNC_KEYS.map((k) => ({ command: `layout.sync.${k}`, toggle: true })) }] },
      { id: 'cell', order: 30, items: [{ command: 'layout.maximise' }, { command: 'layout.single' }] },
    ]),
    contextMenus.register('layout.group', (x) => [{ id: 'group', order: 10, items: groupItems(x.chart) }]),
    contextMenus.register(['layout.item', 'layout.tab'], (x) => {
      const id = x.ids?.[0] ?? workspace.id;
      const open = id === workspace.id;
      const recent = workspace.recent().filter((l) => l !== id);
      return [
        {
          id: 'open',
          order: 10,
          items: [
            id !== workspace.id && { command: 'layout.open', arg: { id }, icon: 'folder', checked: undefined },
            x.target === 'layout.tab' &&
              workspace.list().length > 1 && {
                label: 'layout.open',
                icon: 'folder',
                // The ones used last; all of them are behind the button.
                submenu: [
                  ...(recent.length > 0 ? recent : workspace.list().map((l) => l.id).filter((l) => l !== id)).slice(0, 7).map((l) => ({ command: 'layout.open', arg: { id: l }, label: workspace.nameOf(l) })),
                  'separator',
                  { command: 'layout.list', label: 'layout.all' },
                ],
              },
          ],
        },
        {
          id: 'edit',
          order: 20,
          items: [
            open && { command: 'layout.save' },
            open && { command: 'layout.autosave', toggle: true },
          ],
        },
        {
          id: 'file',
          order: 30,
          items: [
            { command: 'layout.favorite', arg: { id }, ...(favorites.has(id) ? { icon: 'star-on' } : {}) },
            { command: 'layout.rename', arg: { id } },
            { command: 'layout.clone', arg: { id } },
            { command: 'layout.copyLink', arg: { id } },
            { command: 'layout.openTab', arg: { id } },
            { command: 'layout.export', arg: { id } },
            x.target === 'layout.tab' && { command: 'chart.csv' },
            x.target === 'layout.tab' && { command: 'layout.new' },
            x.target === 'layout.tab' && { command: 'layout.import' },
          ],
        },
        { id: 'remove', order: 90, items: [{ command: 'layout.delete', arg: { id }, danger: true }] },
      ];
    }),
  ];
  return () => off.forEach((f) => f());
}
