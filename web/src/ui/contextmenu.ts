import { contextMenus, type MenuContext } from '../core/contextmenu';
import type { Unsub } from '../core/events';
import { isTypingTarget } from '../core/hotkeys';
import { isOverlayOpen } from './overlay';

export interface MenuPoint {
  x: number;
  y: number;
  /** The element that was pressed, or has the focus */
  el: Element;
  origin: MenuContext['origin'];
}

export type MenuTargetFn = (p: MenuPoint) => Omit<MenuContext, 'x' | 'y' | 'origin'> | 'none' | null;

const targets = new WeakMap<Element, MenuTargetFn>();

/**
 * Says what a right click, long press or the menu key on `el` (or anything inside
 * it) is about. The innermost element that answers wins; null passes on to its parents,
 * 'none' ends the search without a menu.
 */
export function menuTarget(el: Element, fn: MenuTargetFn): Unsub {
  targets.set(el, fn);
  return () => targets.delete(el);
}

function openAt(p: MenuPoint): boolean {
  for (let el: Element | null = p.el; el; el = el.parentElement) {
    const ctx = targets.get(el)?.(p);
    if (ctx === 'none') return false;
    if (ctx) return contextMenus.open({ ...ctx, x: p.x, y: p.y, origin: p.origin });
  }
  return false;
}

/** A field with a menu of its own, for the finger too, until it is being written in. */
const ownsPress = (el: Element, active: Element | null): boolean => el.matches('[data-own-menu]') && el !== active;

/** Fields, editors and links keep the browser's own menu: copy and paste need it. An editor with its own menu gives it for the mouse only; a long press selects text there. */
const keepsNativeMenu = (target: EventTarget | null, touch = false, active = document.activeElement): boolean =>
  (isTypingTarget(target) && !ownsPress(target as Element, active) && (touch || !targets.has((target as Element).closest('[contenteditable="true"]') ?? (target as Element)))) || Boolean((target as Element | null)?.closest?.('[data-native-menu], a[href]:not([data-own-menu])'));

const HOLD_MS = 500;
const SLOP = 8;

/** Installs right click, long press and Shift+F10 / Menu key for the whole page. */
export function installContextMenus(doc: Document = document): Unsub {
  let hold: { id: number; x: number; y: number; timer: number; el: Element } | null = null;
  /** After a long press: swallow the click, and the native menu event, of the same touch. */
  let held = false;
  /** Something was marked before this touch: that stays. */
  let marked = false;
  const touches = new Set<number>();
  const cancelHold = (): void => {
    if (hold) window.clearTimeout(hold.timer);
    hold = null;
  };

  /** Where the right button went down: a drag with it is no click. And what was being written in then: the press itself puts the cursor into a field. */
  let right: { x: number; y: number; active: Element | null } | null = null;

  const onDown = (ev: PointerEvent): void => {
    held = false;
    if (ev.pointerType === 'mouse') {
      right = ev.button === 2 ? { x: ev.clientX, y: ev.clientY, active: doc.activeElement } : null;
      return;
    }
    touches.add(ev.pointerId);
    cancelHold();
    marked = doc.getSelection()?.isCollapsed === false;
    if (touches.size > 1 || keepsNativeMenu(ev.target, true)) return;
    const el = ev.target as Element;
    const { clientX: x, clientY: y, pointerId: id } = ev;
    const timer = window.setTimeout(() => {
      hold = null;
      if (!el.isConnected || !openAt({ x, y, el, origin: 'touch' })) return;
      held = true;
      // The browser takes the same press for marking a word, before or after this.
      const now = doc.getSelection();
      if (!marked && now?.isCollapsed === false) now.removeAllRanges();
    }, HOLD_MS);
    hold = { id, x, y, timer, el };
  };
  const onMove = (ev: PointerEvent): void => {
    if (hold && ev.pointerId === hold.id && Math.hypot(ev.clientX - hold.x, ev.clientY - hold.y) > SLOP) {
      cancelHold();
    }
  };
  const onUp = (ev: PointerEvent): void => {
    touches.delete(ev.pointerId);
    cancelHold();
    // The click of this touch, if any, comes after, on a busy phone not at once: it would
    // choose what the menu shows under the finger. The next touch counts again at once.
    if (held) window.setTimeout(() => (held = false), 500);
  };
  const swallow = (ev: Event): void => {
    if (!held) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
  };
  /** Keeps the chart below from following the finger that opened the menu. */
  const swallowMove = (ev: Event): void => {
    if (held) ev.stopImmediatePropagation();
  };

  const onContextMenu = (ev: MouseEvent): void => {
    const press = right;
    right = null;
    const active = press ? press.active : doc.activeElement;
    // Shift asks for the browser's menu on purpose.
    if (keepsNativeMenu(ev.target, touches.size > 0, active) || (ev.shiftKey && ev.button === 2)) return;
    ev.preventDefault();
    const moved = press && Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > SLOP;
    if (moved) return;
    // During a touch our own timer decides, so that every browser behaves the same.
    if (held || touches.size > 0) return;
    // Nobody writes in the field whose own menu opens: the next press finds that menu again.
    if (ev.target === doc.activeElement && ev.target !== active) (ev.target as HTMLElement).blur();
    openAt({ x: ev.clientX, y: ev.clientY, el: ev.target as Element, origin: 'mouse' });
  };

  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'ContextMenu' && !(ev.key === 'F10' && ev.shiftKey)) return;
    if (keepsNativeMenu(ev.target)) return;
    ev.preventDefault();
    if (isOverlayOpen()) return;
    const el = doc.activeElement ?? doc.body;
    const r = el.getBoundingClientRect();
    openAt({
      x: r.left + Math.min(r.width / 2, 160),
      y: r.top + Math.min(r.height / 2, 200),
      el,
      origin: 'keyboard',
    });
  };

  const capture = { capture: true } as const;
  doc.addEventListener('pointerdown', onDown, capture);
  doc.addEventListener('pointermove', onMove, capture);
  doc.addEventListener('pointerup', onUp, capture);
  doc.addEventListener('pointercancel', onUp, capture);
  doc.addEventListener('click', swallow, capture);
  doc.addEventListener('selectstart', swallow, capture);
  doc.addEventListener('touchmove', swallowMove, capture);
  doc.addEventListener('contextmenu', onContextMenu);
  doc.addEventListener('keydown', onKey);
  return () => {
    cancelHold();
    doc.removeEventListener('pointerdown', onDown, capture);
    doc.removeEventListener('pointermove', onMove, capture);
    doc.removeEventListener('pointerup', onUp, capture);
    doc.removeEventListener('pointercancel', onUp, capture);
    doc.removeEventListener('click', swallow, capture);
    doc.removeEventListener('selectstart', swallow, capture);
    doc.removeEventListener('touchmove', swallowMove, capture);
    doc.removeEventListener('contextmenu', onContextMenu);
    doc.removeEventListener('keydown', onKey);
  };
}
