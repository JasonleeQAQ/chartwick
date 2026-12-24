import { t } from '../core/i18n';
import { store } from '../core/store';
import { unsent } from '../core/unsent';
import { socket } from '../net/market';
import { confirmDialog } from '../ui/dialog';
import { toast, toastLog } from '../ui/toast';
import './later-messages';
import { session } from './session';
import { wish, type Wish } from './wish';

// Here before it is needed: signing out must also say so when the server cannot be reached.
void import('./signout').catch(() => undefined);

/** Sends what the server does not have yet. When some of it cannot be sent, the user says whether to go without it. */
async function mayGo(): Promise<boolean> {
  const [stored, sent] = await Promise.all([store.saved(), unsent.send()]);
  if (stored && sent && !unsent.any()) return true;
  return confirmDialog({ title: t('account.unsent'), message: t('account.unsent.ask'), confirm: t('account.unsent.go'), danger: true });
}

/** What is on screen goes at once; `session` then signs out before anything else, however long it takes. */
async function end(which: Wish): Promise<void> {
  toastLog.forget?.();
  session.leave();
  wish.set(which);
  await session.remount();
}

export async function logout(): Promise<void> {
  if (await mayGo()) await end('one');
}

export async function logoutAll(): Promise<void> {
  const title = t('account.logoutAll').replace('…', '');
  if (!(await confirmDialog({ title, message: t('account.logoutAll.ask'), confirm: title, danger: true }))) return;
  if (await mayGo()) await end('all');
}

export async function changePassword(): Promise<void> {
  if (!(await (await import('./auth')).changePassword())) return;
  // The cookie is new; the socket still runs on the old session.
  socket.disconnect();
  socket.connect();
  toast({ title: t('account.password.done'), keep: true });
}
