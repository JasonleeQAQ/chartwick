import { prefs } from '../../core/store';
import { t } from '../../core/i18n';
import type { AlertNotify, AlertTrigger } from '../../net/types';

/** How firing alerts make themselves known, on every device. */
export interface AlertSettings {
  /** 0–100 */
  volume: number;
  mute: boolean;
  /** Seconds a popup stays; 0 until it is closed */
  popupSeconds: number;
  /** System notifications, where the browser allows them */
  system: boolean;
}

export const DEFAULTS: AlertSettings = { volume: 60, mute: false, popupSeconds: 10, system: true };

export const popupChoices = (): Array<{ value: number; label: string }> => [...[5, 10, 20, 30, 60].map((n) => ({ value: n, label: t('alert.span.s', { n }) })), { value: 0, label: 'alert.settings.popup.never' }];

export type SortKey = 'symbol' | 'name' | 'message' | 'created' | 'fired' | 'status';
export type ListColumn = 'name' | 'message' | 'meta' | 'price';
export type LogColumn = 'name' | 'message' | 'values' | 'webhook';

/** What the alerts panel shows and how. */
export interface AlertView {
  sort: SortKey;
  desc: boolean;
  onlySymbol: boolean;
  status: string;
  type: string;
  hide: ListColumn[];
  logSymbol: boolean;
  logTf: boolean;
  logType: string;
  logHide: LogColumn[];
}

export const VIEW: AlertView = {
  sort: 'created',
  desc: true,
  onlySymbol: false,
  status: '',
  type: '',
  hide: [],
  logSymbol: false,
  logTf: false,
  logType: '',
  logHide: [],
};

/** What the next new alert starts with: what the last one had. */
export interface AlertDefaults {
  notify: AlertNotify;
  trigger: AlertTrigger;
  /** Seconds from now, 0 for never */
  expires: number;
}

export const alertPrefs = {
  settings: (): AlertSettings => ({ ...DEFAULTS, ...prefs.get<Partial<AlertSettings>>('alerts', {}) }),
  setSettings: (v: AlertSettings): void => prefs.set('alerts', v),
  view: (): AlertView => ({ ...VIEW, ...prefs.get<Partial<AlertView>>('alertView', {}) }),
  setView: (p: Partial<AlertView>): void => prefs.set('alertView', { ...alertPrefs.view(), ...p }),
  onView: (fn: () => void) => prefs.on('alertView', fn),
  onSettings: (fn: () => void) => prefs.on('alerts', fn),
  next(): AlertDefaults {
    const last = prefs.get<{ trigger?: AlertTrigger; expires?: number; popup?: boolean; push?: boolean; sound?: AlertNotify['sound'] | null }>('alertNext', {});
    const sound = last.sound === undefined ? { id: 'bell', seconds: 0 } : (last.sound ?? undefined);
    return { trigger: last.trigger ?? 'once', expires: last.expires ?? 0, notify: { popup: last.popup ?? true, push: last.push ?? false, sound } };
  },
  /** Without the webhook: an address may hold a secret of its receiver, and is given anew for each alert. */
  setNext: ({ trigger, expires, notify }: AlertDefaults): void =>
    prefs.set('alertNext', { trigger, expires, popup: notify.popup, push: notify.push ?? false, sound: notify.sound ?? null }),
  /** Ticks it for the next new alert, unless one was made with or without it before. */
  offerPush(): void {
    const last = prefs.get<{ push?: boolean }>('alertNext', {});
    if (last.push === undefined) prefs.set('alertNext', { ...last, push: true });
  },
  seen: (): number => prefs.get<number>('alertsSeen', 0),
  setSeen: (sec: number): void => prefs.set('alertsSeen', sec),
  /** Up to when the summary after a quiet time has been read */
  told: (): number => prefs.get<number>('alertsTold', 0),
  setTold: (sec: number): void => prefs.set('alertsTold', sec),
  onTold: (fn: () => void) => prefs.on('alertsTold', fn),
  onSeen: (fn: () => void) => prefs.on('alertsSeen', fn),
};
