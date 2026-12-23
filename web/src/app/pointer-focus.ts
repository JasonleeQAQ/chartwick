import { Disposer, type Unsub } from '../core/events';
import { isTypingTarget } from '../core/hotkeys';

/**
 * A button pressed with the mouse or a finger does not keep the keyboard: it goes back to where it was, so that the
 * arrows go on in the list and the space bar does not press the button once more. Dialogs opened by the button give
 * the focus back to that place too. Buttons inside dialogs and menus, and those pressed with keys, are left alone.
 */
export function registerPointerFocus(): Unsub {
  const off = new Disposer();
  let before: Element | null = null;
  const inside = (el: Element): boolean => el.closest('.shell') !== null;
  off.listen(window, 'pointerdown', () => (before = document.activeElement), { capture: true });
  off.listen(
    window,
    'click',
    (ev) => {
      const el = document.activeElement;
      // A click made by Enter or the space bar has no count.
      if (ev.detail === 0 || !(el instanceof HTMLButtonElement) || !(ev.target instanceof Node) || !el.contains(ev.target) || !inside(el)) return;
      const back = before instanceof HTMLElement && before.isConnected && !(before instanceof HTMLButtonElement) && !isTypingTarget(before) && inside(before) ? before : null;
      if (back) back.focus({ preventScroll: true });
      else el.blur();
    },
    { capture: true },
  );
  return () => off.dispose();
}
