/** Why this browser cannot get messages without an open page. */
export type PushBar = 'insecure' | 'install' | 'missing' | 'denied';

export interface Surroundings {
  secure: boolean;
  agent: string;
  touches: number;
  /** Opened from the home screen, without the bars of a browser */
  installed: boolean;
  /** Has all three: service workers, the push service and notifications */
  able: boolean;
  permission: NotificationPermission;
}

/** iPads say that they are Macs; no Mac has a touch screen. */
const isApple = (s: Surroundings): boolean => /\b(iPhone|iPad|iPod)\b/.test(s.agent) || (/\bMacintosh\b/.test(s.agent) && s.touches > 1);

export function barOf(s: Surroundings): PushBar | null {
  if (!s.secure) return 'insecure';
  if (!s.able) return isApple(s) && !s.installed ? 'install' : 'missing';
  return s.permission === 'denied' ? 'denied' : null;
}

export const surroundings = (): Surroundings => ({
  secure: window.isSecureContext,
  agent: navigator.userAgent,
  touches: navigator.maxTouchPoints,
  installed: matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true,
  able: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
  permission: 'Notification' in window ? Notification.permission : 'default',
});

/** A key as the server writes it, in bytes. */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const text = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

/** Whether a subscription is for the server with this key. */
export function isFor(key: string, s: { options: { applicationServerKey: ArrayBuffer | null } }): boolean {
  const has = s.options.applicationServerKey;
  if (!has) return false;
  const [a, b] = [new Uint8Array(has), keyBytes(key)];
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
