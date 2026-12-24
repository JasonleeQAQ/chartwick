import { t } from '../core/i18n';
import { unsent } from '../core/unsent';
import { postLogout, postLogoutAll } from '../net/api-auth';
import { h } from '../ui/dom';
import './signout-messages';
import { wish } from './wish';

/** On a connection that is dead without saying so the browser waits for minutes, with nothing on screen. */
const MOST_MS = 10_000;
/** Whoever has just signed out here may change their mind. Later it may be somebody else who sits there. */
const STAY_MS = 60_000;

/** Only in the page that was signed out, and only for a while; null after that. `enter` opens the page again. */
function stay(enter: () => void): HTMLElement | null {
  const left = (): number => wish.at + STAY_MS - Date.now();
  if (left() <= 0) return null;
  const el = h('button', { type: 'button', class: 'btn' }, t('signout.stay'));
  setTimeout(() => el.remove(), left());
  el.addEventListener('click', () => {
    if (left() <= 0) return el.remove(); // the computer was asleep
    wish.set(null);
    enter();
  });
  return el;
}

/**
 * Carries out the wish to sign out. Without an answer the session goes on, and with it what was entered: the error then
 * brings along what its card says besides.
 */
export async function signOut(enter: () => void): Promise<void> {
  try {
    const late = new Promise((_, no) => setTimeout(() => no(new Error(t('signout.late'))), MOST_MS));
    await Promise.race([(wish.get() === 'all' ? postLogoutAll : postLogout)(), late]);
  } catch (err) {
    // A 401 says that it is over already.
    if ((err as { status?: number }).status !== 401) {
      const more = [stay(enter), h('p', { class: 'muted' }, t('signout.waits'))].filter((x) => x !== null);
      throw Object.assign(err as Error, { more });
    }
  }
  wish.set(null);
  unsent.forget();
}
