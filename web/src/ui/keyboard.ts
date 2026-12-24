import type { Unsub } from '../core/events';
import { isTouch } from './dom';

/** Less than this is a bar of the browser, not a keyboard. */
const LEAST = 120;

export interface Room {
  /** Height covered at the bottom */
  keys: number;
  /** How far the browser has pushed the page up */
  top: number;
  height: number;
}

/** What the keyboard leaves of the page: it lies over it and the page does not get smaller. Null while there is none. */
export function roomOf(page: number, view: { height: number; offsetTop: number; scale: number }): Room | null {
  // Two fingers have made the page larger: then less of it is seen, too.
  if (view.scale > 1.01) return null;
  const keys = Math.round(page - view.height - view.offsetTop);
  if (page - view.height < LEAST) return null;
  return { keys: Math.max(0, keys), top: Math.max(0, Math.round(view.offsetTop)), height: Math.round(view.height) };
}

/**
 * Tells the style sheets what the keyboard of a phone covers (`.keys-up`, --keys, --view-top, --view), so that what is
 * being written in, and the buttons under it, stay in sight.
 */
export function watchKeyboard(): Unsub {
  const view = window.visualViewport;
  if (!view || !isTouch()) return () => undefined;
  const root = document.documentElement;
  let up = false;
  const fit = (): void => {
    const room = roomOf(root.clientHeight, view);
    if (!room && !up) return;
    const opened = !up;
    up = room !== null;
    root.classList.toggle('keys-up', up);
    for (const [name, v] of [['--keys', room?.keys], ['--view-top', room?.top], ['--view', room?.height]] as const) {
      if (v === undefined) root.style.removeProperty(name);
      else root.style.setProperty(name, `${v}px`);
    }
    // Safari leaves the page where it had pushed it.
    if (!up) return window.scrollTo(0, 0);
    if (opened) requestAnimationFrame(() => document.activeElement?.scrollIntoView({ block: 'nearest' }));
  };
  view.addEventListener('resize', fit);
  view.addEventListener('scroll', fit);
  return () => {
    view.removeEventListener('resize', fit);
    view.removeEventListener('scroll', fit);
  };
}
