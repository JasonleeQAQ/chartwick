import { contextMenus, type MenuTarget } from '../core/contextmenu';
import type { Unsub } from '../core/events';
import { panels } from './registry';

/**
 * The head of a panel, its tab and what no row covers have one menu: what can be done with the panel. Here its feature
 * adds the entries of a target of its own, before the others while the panel is open. `data` as that target needs it.
 */
export const ownMenu = (id: string, target: MenuTarget, data?: () => unknown): Unsub =>
  contextMenus.register('panel.tab', (x) => {
    if (x.ids?.[0] !== id) return [];
    const from = panels.isOpen(id) ? 0 : 30;
    return contextMenus.sections({ ...x, target, data: data?.() }).map((s) => ({ ...s, id: `${id}.${s.id}`, order: from + s.order / 100 }));
  });
