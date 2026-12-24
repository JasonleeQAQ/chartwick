import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import type { AlertItem } from '../../net/types';
import { toast } from '../../ui/toast';
import { alertName } from './format';
import './messages';
import { nearTime } from './quiet';
import { alerts } from './service';

/** Makes alerts and deletes them again, one after the other, however fast undo and redo are pressed. */
function switcher(list: readonly AlertItem[]): { set(want: boolean): Promise<void>; there(): boolean } {
  let now = list;
  let there = true;
  let last = Promise.resolve();
  return {
    there: () => there,
    set: (want) => {
      last = last
        .then(async () => {
          if (want === there) return;
          if (want) now = await alerts.restore(now);
          else await alerts.bulk('delete', now);
          there = want;
        })
        .catch((err: Error) => void toast({ title: t('common.failed', { error: err.message }), kind: 'error' }));
      return last;
    },
  };
}

/** Deletes alerts so that it can be undone. */
export async function removeAlerts(list: readonly AlertItem[]): Promise<void> {
  const it = switcher(list);
  const label = list.length === 1 ? t('alert.deleted') : t('alert.deleted.many', { n: list.length });
  const deleted = it.set(false);
  // Before the server has answered: an undo pressed meanwhile must not hit the step before this one.
  charts.host?.undo.push({ label, undo: () => void it.set(true), redo: () => void it.set(false) });
  await deleted;
  if (!it.there()) toast({ title: label, body: t('alert.deleted.undo'), onClick: () => void it.set(true) });
}

/** A new alert: said shortly, with the way back and the way to change it. */
export function madeNotice(a: AlertItem): void {
  const it = switcher([a]);
  const stack = charts.host?.undo;
  const step = { label: t('alert.made'), undo: () => void it.set(false), redo: () => void it.set(true) };
  stack?.push(step);
  const q = alerts.quiet;
  toast({
    title: t('alert.made'),
    body: alertName(a),
    note: q?.quiet && !a.notify.loud ? (q.until ? t('alert.made.quiet', { time: nearTime(q.until, alerts.now()) }) : t('alert.made.quietAlways')) : undefined,
    timeout: 8000,
    actions: [
      // Pressed at once it takes the step off the list; later there may be others on top of it.
      { label: t('cmd.undo'), run: () => (stack?.last === step ? stack.undo() : step.undo()) },
      { label: t('common.edit'), run: () => commands.run('alert.edit', { ids: [a.id] }) },
    ],
    menu: () => (alerts.get(a.id) ? { target: 'alertLine', ids: [a.id], title: alertName(a) } : 'none'),
  });
}
