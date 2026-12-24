import { page } from '../core/page';
import { texts } from '../core/texts';
import { askEarly, forgetEarly, getAuthStatus, setUnauthorizedHandler } from '../net/api-first';
import { socket } from '../net/market';
import type { AuthStatus } from '../net/types';
import { closeAllOverlays } from '../ui/overlay';
import { toastLog } from '../ui/toast';
import { showBroken, showOffline } from './cards';
import { applyCachedLook, noteSignedIn, wasSignedIn } from './look';
import { wish } from './wish';

let root: HTMLElement;
let unmount: (() => void) | null = null;
let checking = false;

function leave(): void {
  page.leaving = true;
  closeAllOverlays();
  page.leaving = false;
  unmount?.();
  unmount = null;
}

/** Ends waiting for what `whenBack` waits for */
let stop = (): void => undefined;
let tries = 0;

/** Does it when the network is back or the page is looked at again; with a time also after that. */
function whenBack(fn: () => void, ms = 0): void {
  const go = (): void => {
    if (document.visibilityState === 'hidden') return;
    fn();
  };
  const timer = ms > 0 ? setTimeout(fn, ms) : undefined;
  window.addEventListener('online', go);
  document.addEventListener('visibilitychange', go);
  stop = () => {
    clearTimeout(timer);
    window.removeEventListener('online', go);
    document.removeEventListener('visibilitychange', go);
    stop = () => undefined;
  };
}

/** The sign-in is on screen: somebody may have signed in on another tab of this browser. */
const elsewhere = (): void =>
  void getAuthStatus().then(
    (s) => (!unmount && s.authenticated ? enter() : undefined),
    () => undefined,
  );

let entering: Promise<void> | null = null;

/** Shows the sign-in screen or the workspace, whatever the server says. Also builds the workspace anew. */
const enter = (): Promise<void> => (entering ??= build().finally(() => (entering = null)));

async function build(): Promise<void> {
  stop();
  try {
    if (wish.get()) await (await import('./signout')).signOut(() => void enter());
    // Most likely it is the workspace again: its code need not wait for the answer.
    else if (wasSignedIn()) import('./boot').catch(() => undefined);
    const [s] = await Promise.all([getAuthStatus(), texts('first')]);
    const out = s.needsSetup || !s.authenticated;
    noteSignedIn(!out);
    // Signed out from another device: nothing of the messages stays here either.
    if (out) toastLog.forget?.();
    leave();
    if (out) forgetEarly();
    tries = 0;
    if (out) {
      (await import('./auth')).showAuth(root, s.needsSetup ? 'setup' : 'login', () => {
        // Another tab still waits to end the session before this one. "All" means this one too.
        if (wish.get() === 'one') wish.set(null);
        void enter();
      });
      return whenBack(elsewhere);
    }
    const { mountApp } = await import('./boot');
    unmount = await mountApp(root);
  } catch (err) {
    leave();
    const { name, message, more } = err as Error & { more?: Node[] };
    if (name === 'StartError') showBroken(root, message);
    else {
      showOffline(root, message, () => void enter(), more);
      whenBack(() => void enter(), Math.min(3000 * 2 ** tries++, 30_000));
    }
  }
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * A request or the socket was refused: the session may have ended, or only the connection. A "no" counts when it is
 * repeated, or when nobody answers the second time: a new password closes the sockets of all devices a moment before
 * the one that gave it has its new cookie. Without any answer it is asked again until there is one, as a socket the
 * server has closed for good says so only once, and the page would go on showing its data.
 */
async function lost(): Promise<void> {
  if (checking || !unmount) return;
  checking = true;
  try {
    const ask = (): Promise<AuthStatus | null> => getAuthStatus().catch(() => null);
    let s = await ask();
    for (let wait = 2000; !s && unmount; wait = Math.min(wait * 2, 30_000)) {
      await pause(wait);
      s = await ask();
    }
    if (s && !s.authenticated) {
      await pause(500);
      s = (await ask()) ?? s;
    }
    if (!unmount) return; // signed out here meanwhile
    if (s?.authenticated) socket.connect();
    else if (s) await enter();
  } finally {
    checking = false;
  }
}

export const session = {
  start(el: HTMLElement): Promise<void> {
    root = el;
    applyCachedLook();
    setUnauthorizedHandler(() => void lost());
    if (wasSignedIn() && !wish.get()) askEarly();
    return enter();
  },
  /** Anew, also when it is being built just now */
  remount: (): Promise<void> => Promise.resolve(entering).then(enter),
  lost,
  /** Takes down what is on screen; `remount` comes next. */
  leave,
};
