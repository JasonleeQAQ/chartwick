import type { Unsub } from '../core/events';
import { socket } from '../net/market';
import { session } from './session';
import { wish } from './wish';

/** Time for the tab that signs out: when the server answers it, that ends the connection of this one too. */
const WAIT_MS = 3000;

/**
 * Another tab of this browser wishes to sign out and gets no answer, or was closed before it had one. The session is the
 * same here, so this one takes down its page too and carries the wish out.
 */
export function watchWish(): Unsub {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = (): void => {
    if (!wish.get()) {
      clearTimeout(timer);
      timer = undefined;
    } else timer ??= setTimeout(go, WAIT_MS);
  };
  const go = (): void => {
    timer = undefined;
    if (!wish.get()) return;
    session.leave();
    void session.remount();
  };
  window.addEventListener('storage', look);
  // A tab the browser had put to sleep may not have been told.
  document.addEventListener('visibilitychange', look);
  const off = socket.events.on('resumed', look);
  look();
  return () => {
    clearTimeout(timer);
    window.removeEventListener('storage', look);
    document.removeEventListener('visibilitychange', look);
    off();
  };
}
