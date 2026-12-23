import { contextMenus, isItem, type ResolvedMenu } from '../core/contextmenu';
import type { Unsub } from '../core/events';
import { openMenu, type MenuItem } from './menu';

/** For a menu that shows the entries of a target among others. */
export const toMenuItems = (items: ResolvedMenu): MenuItem[] => items.map((it) => (isItem(it) ? { ...it, submenu: it.submenu && toMenuItems(it.submenu) } : it));

/** Shows the menus that `installContextMenus` asks for. */
export function showContextMenus(): Unsub {
  contextMenus.setRenderer((ctx, items) => {
    openMenu({ x: ctx.x, y: ctx.y }, toMenuItems(items), {
      className: 'context-menu',
      sheet: true,
      title: ctx.title,
      selectFirst: ctx.origin === 'keyboard',
    });
  });
  return () => contextMenus.setRenderer(null);
}
