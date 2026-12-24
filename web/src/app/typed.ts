import { Disposer, type Unsub } from '../core/events';
import { t } from '../core/i18n';
import { isTouch } from '../ui/dom';
import { dismissTop, topOverlay } from '../ui/overlay';
import { toast } from '../ui/toast';

/** So long the second attempt counts as an answer to the message */
const AGAIN = 4000;

/** Dialogs and small forms something was written in, and when it was last tried to leave them */
const written = new WeakMap<Element, number>();

/**
 * Closes what lies on top, for a swipe or a tap that may have been meant otherwise: a dialog with something written in
 * it says so first, and goes with the second attempt. Its own buttons and Escape do not ask.
 */
export function leaveTop(): void {
  const top = topOverlay();
  const tried = top && written.get(top);
  if (tried === null || tried === undefined || Date.now() - tried < AGAIN) return dismissTop();
  written.set(top as Element, Date.now());
  toast({ title: t('dialog.typed'), timeout: AGAIN });
}

export function watchTyped(): Unsub {
  const off = new Disposer();
  if (!isTouch()) return () => undefined;
  off.listen(document, 'input', (ev) => {
    const field = ev.target as Element;
    const top = field.closest('.backdrop, .popover');
    // What one searches with is no work, and what has neither a main button nor one that sends keeps nothing.
    if (!ev.isTrusted || !top || written.has(top) || !field.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], .search-input)')) return;
    if (top.querySelector('.dialog-foot .primary, [type="submit"]')) written.set(top, 0);
  });
  off.listen(
    window,
    'click',
    (ev) => {
      const el = ev.target as Element;
      if (!el.matches?.('.backdrop') || !written.has(el) || topOverlay() !== el) return;
      ev.stopPropagation();
      leaveTop();
    },
    { capture: true },
  );
  return () => off.dispose();
}
