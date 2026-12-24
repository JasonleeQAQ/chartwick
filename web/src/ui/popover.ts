import { h, type Child } from './dom';
import { isInsideOrAbove, pushOverlay } from './overlay-open';
import './ui.css';

export type Anchor = HTMLElement | { x: number; y: number };

export interface PopoverOptions {
  className?: string;
  /** Edge of the anchor to line up with. */
  align?: 'start' | 'end';
  /** 'right' opens beside the anchor (submenus, toolbars). */
  side?: 'bottom' | 'right' | 'left';
  gap?: number;
  onClose?: () => void;
  label?: string;
  /** Close when what it is about scrolls away, the wheel turns outside, or the window loses focus (menus). */
  transient?: boolean;
  /** A press on the anchor leaves it open (submenus). Otherwise the anchor is a button that opens and closes. */
  keepOnAnchor?: boolean;
  /** What Escape does; closes this popover by default. */
  onEscape?: () => void;
}

export interface PopoverHandle {
  el: HTMLElement;
  close(): void;
  reposition(): void;
  /** Where it ended up; a submenu continues in the direction of its parent. */
  side(): 'bottom' | 'right' | 'left';
}

// A press on the anchor of an open popover closes it; the click that follows must not open it again.
let justClosed: { anchor: Anchor; at: number } | null = null;

/** Opens content next to an anchor. Returns null when this click just closed the same popover. */
export function openPopover(
  anchor: Anchor,
  content: Child,
  opts: PopoverOptions = {},
): PopoverHandle | null {
  if (justClosed && justClosed.anchor === anchor && performance.now() - justClosed.at < 400) {
    justClosed = null;
    return null;
  }
  // What the popover is about; for a point, what lies there now.
  const about = anchor instanceof HTMLElement ? anchor : document.elementFromPoint(anchor.x, anchor.y);
  const el = h('div', { class: `popover ${opts.className ?? ''}`.trim(), 'aria-label': opts.label }, content);
  document.body.appendChild(el);
  if (anchor instanceof HTMLElement) anchor.classList.add('open');

  let open = true;
  const close = (): void => {
    if (!open) return;
    open = false;
    pop();
    window.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('wheel', onWheel, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('blur', close);
    if (anchor instanceof HTMLElement) anchor.classList.remove('open');
    el.remove();
    opts.onClose?.();
  };
  const onDown = (ev: PointerEvent): void => {
    const target = ev.target as Node | null;
    if (isInsideOrAbove(el, target)) return;
    if (anchor instanceof HTMLElement && anchor.contains(target)) {
      if (opts.keepOnAnchor) return;
      justClosed = { anchor, at: performance.now() };
    }
    close();
  };
  const onWheel = (ev: Event): void => {
    if (!isInsideOrAbove(el, ev.target as Node | null)) close();
  };
  // A list elsewhere that gets shorter by itself scrolls too; that is no reason to take the menu away.
  // Nor is the event of a scroll that ended before the menu opened: it comes a frame late.
  const from = about?.getBoundingClientRect();
  const onScroll = (ev: Event): void => {
    if (!(ev.target as Node | null)?.contains(about)) return;
    const now = about?.getBoundingClientRect();
    if (from && now && Math.abs(now.top - from.top) < 1 && Math.abs(now.left - from.left) < 1) return;
    onWheel(ev);
  };
  const pop = pushOverlay({ el, dismiss: opts.onEscape ?? close, modal: false });
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('resize', close);
  if (opts.transient) {
    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('blur', close);
  }
  let side = opts.side ?? 'bottom';
  const reposition = (): void => void (side = placeBeside(el, anchor, opts));
  reposition();
  return { el, close, reposition, side: () => side };
}

const EDGE = 6;

/** Puts el next to the anchor, on the other side where there is no room, and always inside the window. */
export function placeBeside(
  el: HTMLElement,
  anchor: Anchor,
  opts: Pick<PopoverOptions, 'side' | 'align' | 'gap'>,
): 'bottom' | 'right' | 'left' {
  const atPoint = !(anchor instanceof HTMLElement);
  const r = atPoint ? new DOMRect(anchor.x, anchor.y, 0, 0) : anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  el.style.maxHeight = `${vh - 2 * EDGE}px`;
  const { width, height } = el.getBoundingClientRect();
  const gap = opts.gap ?? (atPoint ? 1 : 4);
  let side = opts.side ?? 'bottom';
  let x: number;
  let y: number;
  if (side !== 'bottom') {
    const right = r.right + gap;
    const left = r.left - gap - width;
    const fitsRight = right + width <= vw - EDGE;
    const fitsLeft = left >= EDGE;
    if (side === 'right' && !fitsRight && (fitsLeft || r.left > vw - r.right)) side = 'left';
    else if (side === 'left' && !fitsLeft && (fitsRight || r.left <= vw - r.right)) side = 'right';
    x = side === 'right' ? right : left;
    y = r.top;
  } else {
    x = opts.align === 'end' ? r.right - width : r.left + (atPoint ? gap : 0);
    // A menu shifted over the pointer would catch the release of the button, so at a point it flips.
    if (atPoint && x + width > vw - EDGE && r.left - gap - width >= EDGE) x = r.left - gap - width;
    y = r.bottom + gap;
    if (y + height > vh - EDGE && r.top - gap - height >= EDGE) y = r.top - gap - height;
  }
  el.style.left = `${Math.round(Math.max(EDGE, Math.min(x, vw - EDGE - width)))}px`;
  el.style.top = `${Math.round(Math.max(EDGE, Math.min(y, vh - EDGE - height)))}px`;
  return side;
}
