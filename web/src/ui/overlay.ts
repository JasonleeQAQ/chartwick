/**
 * Everything that floats above the workspace and takes the keyboard: dialogs,
 * menus, popovers. Escape goes to the topmost one, and shortcuts stay off while any is open.
 */
export interface Overlay {
  el: HTMLElement;
  /** Escape was pressed while this is on top. */
  dismiss(): void;
  modal: boolean;
  /** Steps inside it that Back and Escape undo before they close it: submenus of a sheet */
  levels?(): number;
  up?(): void;
}

/** For overlay-open.ts, which puts them there. */
export const stack: Overlay[] = [];

/** Told after one has opened or closed: the keyboard navigation follows with the focus, messages make room, Back on a phone has its entries. */
export const overlayWatch = new Set<() => void>();
export const changed = (): void => overlayWatch.forEach((fn) => fn());

export const overlayDepth = (): number => stack.reduce((n, o) => n + 1 + (o.levels?.() ?? 0), 0);
/** One step inside the topmost one; false when it has none, and is to be closed. */
export function stepUp(): boolean {
  const top = stack.at(-1);
  if (!top?.levels?.()) return false;
  top.up?.();
  return true;
}
export const dismissTop = (): void => stack.at(-1)?.dismiss();
export const isOverlayOpen = (): boolean => stack.length > 0;
export const overlays = (): HTMLElement[] => stack.map((o) => o.el);
export const topOverlay = (): HTMLElement | null => stack.at(-1)?.el ?? null;

export function closeAllOverlays(): void {
  for (const o of stack.slice().reverse()) o.dismiss();
}
