import { t } from '../core/i18n';
import { store } from '../core/store';
import { getAuthStatus, postLogout, postLogoutAll, setUnauthorizedHandler } from '../net/api';
import { socket } from '../net/market';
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
    const s = await getAuthStatus();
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

/** A request or the socket was refused: the session may have ended, or only the connection. */
async function lost(): Promise<void> {
  if (checking || !unmount) return;
  checking = true;
  try {
    const s = await getAuthStatus().catch(() => null);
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
    return enter();
  },
  remount: enter,
  lost,

  async logout(): Promise<void> {
    await store.saved();
    toastLog.forget?.();
    leave();
    await postLogout().catch(() => undefined);
    await enter();
  },

  async logoutAll(): Promise<void> {
    const { confirmDialog } = await import('../ui/dialog');
    const title = t('account.logoutAll').replace('…', '');
    if (!(await confirmDialog({ title, message: t('account.logoutAll.ask'), confirm: title, danger: true }))) return;
    await store.saved();
    toastLog.forget?.();
    leave();
    await postLogoutAll().catch(() => undefined);
    await enter();
  },

  async changePassword(): Promise<void> {
    if (!(await (await import('./auth')).changePassword())) return;
    // The cookie is new; the socket still runs on the old session.
    socket.disconnect();
    socket.connect();
    toast({ title: t('account.password.done'), keep: true });
  },
};
