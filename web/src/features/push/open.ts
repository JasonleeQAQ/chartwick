import { panels } from '../../panels/registry';
import { alerts } from '../../panels/alerts/service';

/** Where a click on a notification leads: to the chart of the alert, or to the log when it is not in it. */
export async function openAlert(id: string): Promise<void> {
  const find = () => alerts.recent.find((e) => e.id === id);
  if (!find()) await alerts.refresh();
  const e = find();
  if (e?.symbol) {
    alerts.markSeen(e.firedAt);
    alerts.onJump(e.symbol, e.tf);
    return;
  }
  alerts.wantLog = true;
  panels.open('alerts');
  // The panel's code may still be on its way.
  alerts.events.emit('showLog', undefined);
}
