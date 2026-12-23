import { argOf } from '../../chart/host';
import type { Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { toast } from '../../ui/toast';
import { loudChoices, timesOf } from './quiet';
import type { SpanArg } from './quiet-fields';
import './quiet-messages';
import { alerts } from './service';

const tried = async (job: Promise<void>): Promise<void> => {
  try {
    await job;
  } catch (err) {
    toast({ title: t('common.failed', { error: (err as Error).message }), kind: 'error' });
  }
};
const excepted = (): boolean => (alerts.quiet?.loudUntil ?? 0) > alerts.now();

export const quietCommands: Command[] = [
  {
    id: 'alert.quiet.use',
    title: 'alert.quiet.use',
    category: 'alert',
    icon: 'bell-off',
    when: () => alerts.quiet !== null,
    checked: () => alerts.quiet?.on ?? false,
    run: async () => {
      const q = alerts.quiet;
      if (q) await tried(alerts.setQuiet({ ...timesOf(q), on: !q.on }));
    },
  },
  {
    id: 'alert.quiet.until',
    title: 'alert.quiet.until',
    category: 'alert',
    icon: 'bell',
    hidden: true,
    when: () => alerts.quiet?.on ?? false,
    run: (raw) => tried(alerts.loudUntil(argOf<{ until: number }>(raw).until ?? 0)),
  },
  {
    id: 'alert.quiet.end',
    title: 'alert.quiet.end',
    category: 'alert',
    icon: 'bell-off',
    hidden: true,
    when: excepted,
    run: () => tried(alerts.loudUntil(0)),
  },
  {
    id: 'alert.quiet.settings',
    title: 'alert.quiet.settings',
    category: 'alert',
    icon: 'settings',
    run: async () => (await import('./settings')).openAlertSettings('quiet'),
  },
  {
    id: 'alert.quiet.span.copy',
    title: 'alert.quiet.copy',
    category: 'alert',
    icon: 'copy',
    hidden: true,
    when: (raw) => argOf<SpanArg>(raw).copy !== undefined,
    run: (raw) => argOf<SpanArg>(raw).copy?.(),
  },
  {
    id: 'alert.quiet.span.remove',
    title: 'alert.quiet.remove',
    category: 'alert',
    icon: 'trash',
    hidden: true,
    run: (raw) => argOf<SpanArg>(raw).remove?.(),
  },
];

export function registerQuietMenus(): () => void {
  const off = [
    contextMenus.register('alert.quiet', () => {
      const q = alerts.quiet;
      const choices = q?.on ? loudChoices(q, alerts.now()).map(({ label, vars, until }) => ({ command: 'alert.quiet.until', arg: { until }, label, vars })) : [];
      return [
        { id: 'until', order: 10, items: [...choices, excepted() && { command: 'alert.quiet.end' }] },
        { id: 'use', order: 20, items: [{ command: 'alert.quiet.use', icon: undefined }] },
        { id: 'settings', order: 100, items: [{ command: 'alert.quiet.settings' }] },
      ];
    }),
    contextMenus.register('alert.span', (x) => [
      { id: 'edit', order: 20, items: [(x.data as SpanArg).copy && { command: 'alert.quiet.span.copy', arg: x.data }] },
      { id: 'remove', order: 90, items: [{ command: 'alert.quiet.span.remove', arg: x.data, danger: true }] },
    ]),
  ];
  return () => off.forEach((f) => f());
}
