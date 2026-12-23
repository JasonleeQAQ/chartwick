import { Disposer, type Unsub } from '../core/events';
import { panels } from '../panels/registry';
import { isPhone } from '../ui/dom';
import { dismissTop } from '../ui/overlay';
import './pull-down.css';

const HEADS = '.menu-sheet-title, .menu-sheet-grip, .dialog-head, .dock-right .panel-head';
/** Until here a finger that shakes, from here on a pull */
const SLACK = 8;
/** Pulled this far, or this fast in pixels per millisecond, it closes when it is let go. */
const FAR = 90;
const FAST = 0.5;

/** The browser must not take the pull for a throw: for up to a quarter of a second it would swallow the next tap. */
const ours = (ev: TouchEvent): void => {
  if (ev.cancelable) ev.preventDefault();
};

/** On a phone what came up from below goes down again when it is pulled by its head. */
export function registerPullDown(): Unsub {
  const off = new Disposer();
  let pull: { sheet: HTMLElement; id: number; y: number; at: number; dy: number } | null = null;

  off.listen(window, 'pointerdown', (ev) => {
    // A second finger changes nothing.
    if (!ev.isPrimary) return;
    const head = isPhone() && ev.pointerType !== 'mouse' ? (ev.target as Element).closest?.(HEADS) : null;
    const sheet = head?.closest<HTMLElement>('.menu-sheet, .dialog, .dock-right');
    pull = sheet ? { sheet, id: ev.pointerId, y: ev.clientY, at: ev.timeStamp, dy: 0 } : null;
    // Only for the time of a pull: a listener that may refuse makes the browser wait with all scrolling.
    if (pull) window.addEventListener('touchmove', ours, { passive: false });
  });
  off.listen(window, 'pointermove', (ev) => {
    if (!pull || ev.pointerId !== pull.id) return;
    const dy = ev.clientY - pull.y;
    if (pull.dy === 0) {
      if (dy < SLACK) return;
      // From now on it is no press on the button under the finger.
      pull.sheet.setPointerCapture?.(ev.pointerId);
      pull.sheet.classList.add('pulled');
    }
    pull.dy = Math.max(1, dy);
    pull.sheet.style.translate = `0 ${pull.dy}px`;
  });
  const end = (ev: PointerEvent): void => {
    if (!pull || ev.pointerId !== pull.id) return;
    const { sheet, dy, at } = pull;
    pull = null;
    window.removeEventListener('touchmove', ours);
    if (dy === 0) return;
    sheet.classList.remove('pulled');
    sheet.style.translate = '';
    if (ev.type === 'pointercancel' || (dy < FAR && dy / (ev.timeStamp - at) < FAST)) return;
    if (sheet.matches('.dock-right')) panels.close('right');
    else dismissTop();
  };
  off.listen(window, 'pointerup', end);
  off.listen(window, 'pointercancel', end);
  off.add(() => window.removeEventListener('touchmove', ours));
  return () => off.dispose();
}
