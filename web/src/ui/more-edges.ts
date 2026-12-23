import { perFrame } from '../core/scheduler';
import { Disposer } from '../core/events';

/** Marks the sides of a row to which it can still be scrolled (`data-more="left right"`); ui.css fades it out there. */
export function moreEdges(el: HTMLElement): { look(): void; stop(): void } {
  el.classList.add('more-edges');
  const look = perFrame(() => {
    const rest = el.scrollWidth - el.clientWidth - el.scrollLeft;
    el.dataset.more = [el.scrollLeft > 2 && 'left', rest > 2 && 'right'].filter(Boolean).join(' ');
  });
  const off = new Disposer();
  off.listen(el, 'scroll', look, { passive: true });
  off.listen(window, 'resize', look);
  off.add(() => look.cancel());
  return { look, stop: () => off.dispose() };
}
