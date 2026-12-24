import { contextMenus, isItem, type ResolvedMenu } from '../core/contextmenu';
import type { Unsub } from '../core/events';
import { keepsNativeMenu, openAt } from './contextmenu';
import { openMenu, type MenuItem } from './menu';
import { dismissTop, topOverlay } from './overlay';

/** For a menu that shows the entries of a target among others. */
export const toMenuItems = (items: ResolvedMenu): MenuItem[] => items.map((it) => (isItem(it) ? { ...it, submenu: it.submenu && toMenuItems(it.submenu) } : it));

const MENUS = '.menu-pop, .menu-sheet';

/** Shift+F10 and the Menu key: the menu of what has the focus. */
function onKey(ev: KeyboardEvent): void {
  if (ev.key !== 'ContextMenu' && !(ev.key === 'F10' && ev.shiftKey)) return;
  if (keepsNativeMenu(ev.target)) return;
  ev.preventDefault();
  // Pressed again it closes the menu, with all that hangs on it.
  if (topOverlay()?.matches(MENUS)) {
    while (topOverlay()?.matches(MENUS)) dismissTop();
    return;
  }
  const el = document.activeElement ?? document.body;
  // In a dialog only what lies in it.
  if (topOverlay()?.contains(el) === false) return;
  const r = el.getBoundingClientRect();
  openAt({ x: r.left + Math.min(r.width / 2, 160), y: r.top + Math.min(r.height / 2, 200), el, origin: 'keyboard' });
}

/** Shows the menus that `installContextMenus` asks for, and those the keyboard asks for. */
export function showContextMenus(): Unsub {
  contextMenus.setRenderer((ctx, items) => {
    openMenu({ x: ctx.x, y: ctx.y }, toMenuItems(items), {
      className: 'context-menu',
      sheet: true,
      title: ctx.title,
      selectFirst: ctx.origin === 'keyboard',
    });
  });
  document.addEventListener('keydown', onKey);
  return () => {
    document.removeEventListener('keydown', onKey);
    contextMenus.setRenderer(null);
  };
}
