import { argOf } from '../chart/host';
import { commands } from '../core/commands';
import { contextMenus, type ContextEntry } from '../core/contextmenu';
import { panels } from '../panels/registry';
import { isPhone } from '../ui/dom';
import { SIZE } from './dock';

/** Has the panel at the bottom all the room it can get? */
const tall = (): boolean => panels.size('bottom', 0) >= SIZE.bottom.max();
/** How high it was before; null: the default */
let low: number | null = null;

/** Menu entries that put a movable panel elsewhere. */
const placeItems = (id: string): ContextEntry[] =>
  panels.get(id)?.movable ? ['panel.move.right', 'panel.move.bottom', 'panel.move.float', 'panel.full'].map((command) => ({ command, arg: { ids: [id] } })) : [];

export function registerPanelMenu(): () => void {
  const idOf = (raw: unknown): string => argOf(raw).ids?.[0] ?? '';
  const off = [
    commands.register([
      { id: 'panel.toggle', title: 'panel.open', category: 'panel', hidden: true, run: (raw) => panels.toggle(idOf(raw)) },
      {
        id: 'panel.resetSize',
        title: 'panel.resetSize',
        category: 'panel',
        hidden: true,
        run: (raw) => {
          const d = panels.get(idOf(raw));
          if (d) panels.setSize(d.area, null);
        },
      },
      {
        id: 'panel.tall',
        title: 'panel.tall',
        category: 'panel',
        icon: 'maximize',
        when: (raw) => (argOf(raw).ids ? panels.get(idOf(raw))?.area === 'bottom' : panels.current('bottom') !== null),
        checked: (raw) => (!argOf(raw).ids || panels.isOpen(idOf(raw))) && tall(),
        run: (raw) => {
          const was = tall() && (!argOf(raw).ids || panels.isOpen(idOf(raw)));
          if (argOf(raw).ids) panels.open(idOf(raw));
          const now = panels.size('bottom', 0) || null;
          panels.setSize('bottom', was ? low : Math.ceil(SIZE.bottom.max()));
          if (!was) low = now;
        },
      },
      ...(['right', 'bottom', 'float'] as const).map((area) => ({
        id: `panel.move.${area}`,
        title: `panel.move.${area}`,
        category: 'panel' as const,
        hidden: true,
        when: (raw?: unknown) => !isPhone() && panels.get(idOf(raw))?.movable === true,
        checked: (raw?: unknown) => panels.get(idOf(raw))?.area === area,
        run: (raw?: unknown) => panels.move(idOf(raw), area),
      })),
      {
        id: 'panel.below',
        title: 'panel.below',
        category: 'panel',
        icon: 'panes',
        hidden: true,
        when: (raw) => !isPhone() && panels.current('right') !== null && !panels.isOpen(idOf(raw)) && panels.get(idOf(raw))?.area === 'right',
        run: (raw) => panels.setBelow(idOf(raw)),
      },
      { id: 'panel.swap', title: 'panel.swap', category: 'panel', icon: 'swap', when: () => panels.below !== null, run: () => panels.swap() },
      {
        id: 'panel.full',
        title: 'panel.full',
        category: 'panel',
        icon: 'maximize',
        hidden: true,
        when: (raw) => !isPhone() && panels.get(idOf(raw))?.movable === true,
        checked: () => panels.full,
        run: (raw) => {
          const id = idOf(raw);
          if (panels.below === id) panels.swap();
          panels.open(id);
          panels.setFull(!panels.full);
        },
      },
    ]),
    contextMenus.register('panel.tab', (x) => {
      const d = panels.get(x.ids?.[0] ?? '');
      if (!d) return [];
      const open = panels.isOpen(d.id);
      const arg = { ids: x.ids };
      return [
        {
          id: 'open',
          order: 10,
          items: [
            { command: 'panel.toggle', arg, label: open ? 'panel.close' : 'panel.open', icon: open ? 'x' : d.icon },
            commands.enabled('panel.below', arg) && { command: 'panel.below', arg },
            open && d.area === 'right' && panels.below !== null && { command: 'panel.swap' },
            d.area === 'bottom' && { command: 'panel.tall', arg },
            open && d.area !== 'float' && { command: 'panel.resetSize', arg, icon: 'refresh' },
          ],
        },
        { id: 'place', order: 20, items: placeItems(d.id) },
      ];
    }),
  ];
  return () => off.forEach((f) => f());
}
