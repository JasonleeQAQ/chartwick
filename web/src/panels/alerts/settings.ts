import { deepEqual } from '../../core/equal';
import { t } from '../../core/i18n';
import type { AlertQuiet } from '../../net/types';
import { settingsDialog } from '../../ui/dialog';
import { pushSection } from '../../features/push/section';
import { h } from '../../ui/dom';
import type { Values } from '../../ui/options';
import { toast } from '../../ui/toast';
import { alertPrefs, DEFAULTS, type AlertSettings } from './prefs';
import './messages';
import { QUIET, timesOf } from './quiet';
import { spansField } from './quiet-fields';
import { alerts } from './service';

const SECONDS = [5, 10, 20, 30, 60];

/** How alerts make themselves known: volume, popups, system notifications, and devices without an open page. */
export function openAlertSettings(tab?: 'quiet'): void {
  const devices = pushSection();
  const quiet = alerts.quiet && timesOf(alerts.quiet);
  const off = (v: Values): boolean => (v.quiet as AlertQuiet).on !== true;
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
      // Not before the server has said what they are: saving would replace them.
      ...(quiet
        ? [
            {
              id: 'quiet',
              title: 'alert.quiet',
              specs: [
                { kind: 'bool' as const, key: 'quiet.on', label: 'alert.quiet.use' },
                { kind: 'custom' as const, key: 'quiet.loud', label: 'alert.quiet.times', make: spansField, disabled: off },
                {
                  kind: 'select' as const,
                  key: 'quiet.push',
                  label: 'alert.quiet.push',
                  choices: [
                    { value: 'silent', label: 'alert.quiet.push.silent' },
                    { value: 'none', label: 'alert.quiet.push.none' },
                  ],
                  disabled: off,
                },
                { kind: 'bool' as const, key: 'quiet.holdWebhooks', label: 'alert.quiet.hold', disabled: off },
              ],
              after: h('p', { class: 'settings-note' }, t('alert.quiet.help')),
            },
          ]
        : []),
    ],
    tab,
    values: { ...alertPrefs.settings(), quiet: quiet ?? QUIET },
    defaults: { ...DEFAULTS, quiet: QUIET },
    ready: () => devices.stop,
    onOk: ({ quiet: q, ...v }) => {
      alertPrefs.setSettings(v as unknown as AlertSettings);
      const next = timesOf(q as AlertQuiet);
      if (!quiet || deepEqual(next, quiet)) return;
      alerts.setQuiet(next).catch((err: Error) => toast({ title: t('common.failed', { error: err.message }), kind: 'error' }));
    },
  });
}
