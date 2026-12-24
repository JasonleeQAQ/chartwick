import { t } from '../core/i18n';
import { store } from '../core/store';
import { texts } from '../core/texts';
import { unsent } from '../core/unsent';
import { askEarly, getAuthStatus, postLogout, postLogoutAll, setUnauthorizedHandler } from '../net/api-first';
import { socket } from '../net/market';
import type { AuthStatus } from '../net/types';
import { closeAllOverlays } from '../ui/overlay';
import { toast, toastLog } from '../ui/toast';
import { showBroken, showOffline } from './cards';
import { applyCachedLook } from './look';

let root: HTMLElement;
let unmount: (() => void) | null = null;
let checking = false;

function leave(): void {
  closeAllOverlays();
  unmount?.();
  unmount = null;
}

/** Shows the sign-in screen or the workspace, whatever the server says. Also builds the workspace anew. */
async function enter(): Promise<void> {
  try {
    const [s] = await Promise.all([getAuthStatus(), texts('first')]);
    const out = s.needsSetup || !s.authenticated;
    // Signed out from another device: nothing of the messages stays here either.
    if (out) toastLog.forget?.();
    leave();
    if (out) return (await import('./auth')).showAuth(root, s.needsSetup ? 'setup' : 'login', () => void enter());
    const { mountApp } = await import('./boot');
    unmount = await mountApp(root);
  } catch (err) {
    leave();
    const { name, message } = err as Error;
    if (name === 'StartError') showBroken(root, message);
    else showOffline(root, message, () => void enter());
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

/** Sends what the server does not have yet. When some of it cannot be sent, the user says whether to go without it. */
async function mayGo(): Promise<boolean> {
  const [stored, sent] = await Promise.all([store.saved(), unsent.send()]);
  if (stored && sent && !unsent.any()) return true;
  const dialog = await import('../ui/dialog').catch(() => null);
  // Without a connection it may not even load: then nobody was asked, and nothing is thrown away.
  if (!dialog) toast({ title: t('account.unsent'), body: t('account.unsent.ask'), kind: 'error' });
  return dialog !== null && dialog.confirmDialog({ title: t('account.unsent'), message: t('account.unsent.ask'), confirm: t('account.unsent.go'), danger: true });
}

async function end(post: () => Promise<unknown>): Promise<void> {
  toastLog.forget?.();
  leave();
  // Without an answer the session goes on, and with it what was entered. A 401 says that it is over already.
  const out = await post().then(
    () => true,
    (err: { status?: number }) => err.status === 401,
  );
  if (out) unsent.forget();
  await enter();
}

export const session = {
  start(el: HTMLElement): Promise<void> {
    root = el;
    applyCachedLook();
    setUnauthorizedHandler(() => void lost());
    askEarly();
    void import('./boot').catch(() => undefined); // `enter` says so when it cannot be loaded
    return enter();
  },
  remount: enter,
  lost,

  async logout(): Promise<void> {
    if (await mayGo()) await end(postLogout);
  },

  async logoutAll(): Promise<void> {
    const { confirmDialog } = await import('../ui/dialog');
    const title = t('account.logoutAll').replace('…', '');
    if (!(await confirmDialog({ title, message: t('account.logoutAll.ask'), confirm: title, danger: true }))) return;
    if (await mayGo()) await end(postLogoutAll);
  },

  async changePassword(): Promise<void> {
    if (!(await (await import('./auth')).changePassword())) return;
    // The cookie is new; the socket still runs on the old session.
    socket.disconnect();
    socket.connect();
    toast({ title: t('account.password.done'), keep: true });
  },
};
