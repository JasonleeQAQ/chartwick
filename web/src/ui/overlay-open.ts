import { changed, stack, stepUp, type Overlay } from './overlay';

function onKey(ev: KeyboardEvent): void {
  if (ev.key !== 'Escape' || ev.isComposing) return;
  const top = stack.at(-1);
  if (!top) return;
  ev.preventDefault();
  ev.stopPropagation();
  if (!stepUp()) top.dismiss();
}

export function pushOverlay(o: Overlay): () => void {
  if (stack.length === 0) window.addEventListener('keydown', onKey, true);
  stack.push(o);
  changed();
  return () => {
    const i = stack.indexOf(o);
    if (i >= 0) stack.splice(i, 1);
    changed();
    if (stack.length === 0) window.removeEventListener('keydown', onKey, true);
  };
}

/** True when `node` lies in the overlay `el` or in one opened later (a menu opened from a dialog). */
export function isInsideOrAbove(el: HTMLElement, node: Node | null): boolean {
  const from = stack.findIndex((o) => o.el === el);
  return from >= 0 && node !== null && stack.slice(from).some((o) => o.el.contains(node));
}
