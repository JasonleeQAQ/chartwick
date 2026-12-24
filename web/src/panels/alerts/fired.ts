import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { push } from '../../features/push/service';
import type { AlertLogEntry } from '../../net/types';
import { toast } from '../../ui/toast';
import { subjectOf } from './event';
import { firedNote, firedTitle } from './format';
import { alertPrefs } from './prefs';
import { playOnce, stopSound } from './sound';

/** Another symbol of the same alert so soon, in milliseconds, is one notice with it: as in server/internal/alerts/gather.go. */
const SOON = 2000;
const MOST = 10_000;
const LINES = 6;

interface Burst {
  list: AlertLogEntry[];
  began: number;
  last: number;
  /** Takes its popup away */
  close(): void;
  timer?: number;
}
const bursts = new Map<string, Burst>();

/** What fired with `e` just before, `e` with it; else it begins something new. */
function burstOf(e: AlertLogEntry): Burst {
  const now = Date.now();
  for (const [id, b] of bursts) if (now - b.last >= SOON || now - b.began >= MOST) bursts.delete(id);
  let b = bursts.get(e.alertId);
  // An alert on one symbol says each time what it has to say.
  if (!b || (b.list.length === 1 && b.list[0].symbol === e.symbol)) bursts.set(e.alertId, (b = { list: [], began: now, last: now, close: () => undefined }));
  b.last = now;
  b.list.push(e);
  return b;
}

interface Notice {
  title: string;
  body: string;
  note: string;
  open(): void;
}

function show(b: Burst, e: AlertLogEntry, n: Notice): void {
  const { popupSeconds, system } = alertPrefs.settings();
  const click = (): void => {
    stopSound();
    n.open();
  };
  b.close();
  b.close = toast({ title: n.title, body: n.body, note: n.note, kind: 'alert', timeout: popupSeconds * 1000, onClick: click });
  // The service worker shows the same one.
  if (e.notify.push && push.here) return;
  if (!system || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const x = new Notification(n.title, { body: `${n.body}\n${n.note}`, tag: b.list[0].id });
    x.onclick = () => {
      window.focus();
      click();
      x.close();
    };
  } catch {
    // Android only allows notifications from a service worker; the toast is there.
  }
}

/** One notice for all the symbols an alert fired for at once. */
function many(list: readonly AlertLogEntry[]): Notice {
  const [e] = list;
  const count = t('alert.fired.many', { n: list.length });
  const lines = list.slice(0, LINES).map((x) => {
    const code = shortSymbol(x.symbol);
    const [line] = x.message.split('\n');
    return line.startsWith(code) ? line : `${code} · ${line}`;
  });
  if (list.length > LINES) lines.push(t('alert.fired.more', { n: list.length - LINES }));
  return {
    title: e.name ? `${e.name} · ${count}` : count,
    body: lines.join('\n'),
    note: formatLocal(list[list.length - 1].firedAt),
    open: () => void import('../../features/push/open').then((m) => m.openAlert('log')),
  };
}

/** Tells the user that an alert fired: popup, system notification and sound, as the alert asks. */
export function announce(e: AlertLogEntry, jump: () => void): void {
  const { sound } = e.notify;
  const b = burstOf(e);
  if (b.list.length > 1) {
    if (e.notify.popup) b.timer ??= window.setTimeout(() => { b.timer = undefined; show(b, e, many(b.list)); }, 200);
    return;
  }
  if (sound) playOnce(e.id, sound.id, sound.seconds ?? 0);
  if (!e.notify.popup) return;
  const note = [`${subjectOf(e)}${e.tf ? ` ${e.tf}` : ''}`, ...firedNote(e), formatLocal(e.firedAt)].join(' · ');
  show(b, e, { title: firedTitle(e), body: e.message, note, open: jump });
}
