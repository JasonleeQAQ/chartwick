import { isPhone } from './dom';
import { overlays, overlayWatch } from './overlay';

/** Corners by preference; on phones it is as wide as the screen, so there are only two. */
const SPOTS = ['', 'left', 'top', 'top-left'] as const;
const PHONE_SPOTS = ['', 'top'] as const;
/** Two messages at most where there is little room; the others come when these are gone. */
const TIGHT = 'tight';

type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;
const GAP = 4;
export const overlap = (a: Box, b: Box): boolean => a.left < b.right + GAP && b.left < a.right + GAP && a.top < b.bottom + GAP && b.top < a.bottom + GAP;

/** What has buttons of its own and lies over the page. Menus at the pointer lie over messages, too. */
function covered(): HTMLElement[] {
  const over = overlays().flatMap((el) => (el.matches('.menu-pop') ? [] : el.matches('.backdrop') ? (Array.from(el.children) as HTMLElement[]) : [el]));
  // Panels are drawers on tablets and sheets on phones.
  const docks = ['.dock-float', '[data-keep-clear]', window.innerWidth <= 1024 && '.dock-right', isPhone() && '.dock-bottom'].filter(Boolean).join();
  return [...over, ...document.querySelectorAll<HTMLElement>(docks)];
}

/** Bars with buttons under the charts, `data-lift`: how much higher the messages go for them */
function lift(stack: HTMLElement): number {
  const own = stack.getBoundingClientRect();
  const tops = Array.from(document.querySelectorAll('[data-lift]'), (el) => el.getBoundingClientRect())
    .filter((r) => r.height > 0 && overlap(own, r))
    .map((r) => r.top);
  return tops.length > 0 ? Math.ceil(own.bottom - Math.min(...tops)) + 2 * GAP : 0;
}

/**
 * Keeps the messages off dialogs, sheets and panels that ask to be kept clear: in the first corner
 * where they cover none, and where there is none, at the top, and the dialog gets shorter (`--toast-room`).
 * To be called when a message came or went.
 */
export function keepClear(stack: HTMLElement): () => void {
  const root = document.documentElement;
  let frame = 0;
  let last: unknown[] = [];
  const place = (): void => {
    frame = 0;
    const over = covered();
    const now = [...stack.children, ...over, window.innerWidth, window.innerHeight];
    // To measure anew would move what is scrolled in a dialog that has made room.
    if (root.style.getPropertyValue('--toast-room') && now.length === last.length && now.every((x, i) => x === last[i])) return;
    last = now;
    root.style.removeProperty('--toast-room');
    stack.classList.remove(TIGHT);
    stack.dataset.at = '';
    stack.style.removeProperty('--lift');
    if (!stack.isConnected || stack.children.length === 0) return;
    stack.style.setProperty('--lift', `${lift(stack)}px`);
    const boxes = over.map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
    const spots = isPhone() ? PHONE_SPOTS : SPOTS;
    const fits = (): boolean =>
      spots.some((at) => {
        stack.dataset.at = at;
        const own = stack.getBoundingClientRect();
        return own.top >= 0 && !boxes.some((b) => overlap(own, b));
      });
    if (fits()) return;
    stack.classList.add(TIGHT);
    if (fits()) return;
    stack.dataset.at = 'top';
    root.style.setProperty('--toast-room', `${Math.ceil(stack.getBoundingClientRect().bottom) + 2 * GAP}px`);
  };
  const soon = (): void => void (frame ||= requestAnimationFrame(place));
  const others = new ResizeObserver(soon);
  const watch = (): void => {
    others.disconnect();
    for (const el of [...covered(), ...document.querySelectorAll('.dock, [data-lift]')]) others.observe(el);
    soon();
  };
  overlayWatch.add(watch);
  window.addEventListener('resize', soon);
  // A dialog or a window may have been dragged, a panel opened; a sheet comes up from below.
  for (const type of ['pointerup', 'click', 'keyup', 'animationend']) window.addEventListener(type, () => stack.children.length > 0 && watch(), true);
  watch();
  return place;
}
