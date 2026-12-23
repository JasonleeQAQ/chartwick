import { t } from '../../core/i18n';
import { settingsDialog } from '../../ui/dialog';
import { pushSection } from '../../features/push/section';
import type { Values } from '../../ui/options';
import { alertPrefs, DEFAULTS, type AlertSettings } from './prefs';
import './messages';

const SECONDS = [5, 10, 20, 30, 60];

/** How alerts make themselves known: volume, popups, system notifications, and devices without an open page. */
export function openAlertSettings(): void {
  const devices = pushSection();
  settingsDialog({
    title: t('alert.settings').replace('…', ''),
    className: 'alert-settings',
    tabs: [
      {
        id: 'alerts',
        title: 'alert.title',
        specs: [
          { kind: 'range', key: 'volume', label: 'alert.settings.volume', min: 0, max: 100, step: 5, disabled: (v) => v.mute === true },
          { kind: 'bool', key: 'mute', label: 'alert.settings.mute' },
          {
            kind: 'select',
            key: 'popupSeconds',
            label: 'alert.settings.popup',
            choices: [...SECONDS.map((n) => ({ value: n, label: t('alert.span.s', { n }) })), { value: 0, label: 'alert.settings.popup.never' }],
          },
          { kind: 'bool', key: 'system', label: 'alert.settings.system', tooltip: 'alert.notify.tip' },
        ],
        after: devices.el,
      },
    ],
    values: alertPrefs.settings() as unknown as Values,
    defaults: DEFAULTS as unknown as Values,
    ready: () => devices.stop,
    onOk: (v) => alertPrefs.setSettings(v as unknown as AlertSettings),
  });
}
