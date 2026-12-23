/**
 * Everything that floats above the workspace and takes the keyboard: dialogs,
 * menus, popovers. Escape goes to the topmost one, and shortcuts stay off while any is open.
 */
export interface Overlay {
  el: HTMLElement;
  /** Escape was pressed while this is on top. */
  dismiss(): void;
  modal: boolean;
}

const stack: Overlay[] = [];

/** Told after one has opened or closed: the keyboard navigation follows with the focus, messages make room, Back on a phone has its entries. */
export const overlayWatch = new Set<() => void>();
const changed = (): void => overlayWatch.forEach((fn) => fn());

function onKey(ev: KeyboardEvent): void {
  if (ev.key !== 'Escape' || ev.isComposing) return;
  const top = stack.at(-1);
  if (!top) return;
  ev.preventDefault();
  ev.stopPropagation();
  top.dismiss();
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

export const overlayDepth = (): number => stack.length;
export const dismissTop = (): void => stack.at(-1)?.dismiss();
export const isOverlayOpen = (): boolean => stack.length > 0;
export const overlays = (): HTMLElement[] => stack.map((o) => o.el);
export const topOverlay = (): HTMLElement | null => stack.at(-1)?.el ?? null;

/** True when `node` lies in the overlay `el` or in one opened later (a menu opened from a dialog). */
export function isInsideOrAbove(el: HTMLElement, node: Node | null): boolean {
  const from = stack.findIndex((o) => o.el === el);
  return from >= 0 && node !== null && stack.slice(from).some((o) => o.el.contains(node));
}

export function closeAllOverlays(): void {
  for (const o of stack.slice().reverse()) o.dismiss();
}
