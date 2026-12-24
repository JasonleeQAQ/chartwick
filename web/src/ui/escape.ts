import { held } from './held';

/** Calls `fn` when Escape is pressed, before anyone else hears of the key, until it did or the returned function is called. */
export function onEscape(fn: () => void): () => void {
  const off = (): void => window.removeEventListener('keydown', hear, true);
  const hear = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    off();
    fn();
  };
  window.addEventListener('keydown', hear, true);
  return off;
}

/** Escape gives up whatever is being dragged, before anyone else hears of the key. */
export function giveUpWithEscape(): void {
  window.addEventListener(
    'keydown',
    (ev) => {
      const { give } = held;
      if (ev.key !== 'Escape' || !give) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      held.give = undefined;
      give();
    },
    true,
  );
}
