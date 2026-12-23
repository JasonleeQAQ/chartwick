import { shortSymbol } from '../../core/format';
import { formatLocal } from '../../core/time';
import { push } from '../../features/push/service';
import type { AlertLogEntry } from '../../net/types';
import { toast } from '../../ui/toast';
import { firedNote, firedTitle } from './format';
import { alertPrefs } from './prefs';
import { playOnce, stopSound } from './sound';

/** Tells the user that an alert fired: popup, system notification and sound, as the alert asks. */
export function announce(e: AlertLogEntry, jump: () => void): void {
  const { popupSeconds, system } = alertPrefs.settings();
  const { sound } = e.notify;
  if (sound) playOnce(e.id, sound.id, sound.seconds ?? 0);
  if (!e.notify.popup) return;
  const where = [`${shortSymbol(e.symbol)}${e.tf ? ` ${e.tf}` : ''}`, ...firedNote(e), formatLocal(e.firedAt)].join(' · ');
  toast({
    title: firedTitle(e),
    body: e.message,
    note: where,
    kind: 'alert',
    timeout: popupSeconds * 1000,
    onClick: () => {
      stopSound();
      jump();
    },
  });
  // The service worker shows the same one.
  if (e.notify.push && push.here) return;
  if (!system || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(firedTitle(e), { body: `${e.message}\n${where}`, tag: e.id });
    n.onclick = () => {
      window.focus();
      stopSound();
      jump();
      n.close();
    };
  } catch {
    // Android only allows notifications from a service worker; the toast is there.
  }
}
