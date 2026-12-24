import type { Unsub } from '../../core/events';
import type { AlertItem } from '../../net/types';
import { alerts } from './service';

/** How long the label of an alert on a chart is filled after it has fired, in ms: steadily, nothing blinks */
export const SHOWN_FOR = 8000;

const until = new Map<string, number>();

export const justFired = (id: string): boolean => (until.get(id) ?? 0) > Date.now();

/** Calls fn when an alert of `symbol` has fired, and when that is no longer to be seen. */
export function onFired(symbol: () => string, fn: () => void): Unsub {
  const timers = new Set<number>();
  const off = alerts.events.on('log', ({ entry, fresh }) => {
    if (!fresh || !entry || entry.problem) return;
    until.set(entry.alertId, Date.now() + SHOWN_FOR);
    if (entry.symbol !== symbol()) return;
    fn();
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      for (const [id, at] of until) if (at <= Date.now()) until.delete(id);
      fn();
    }, SHOWN_FOR);
    timers.add(timer);
  });
  return () => {
    off();
    timers.forEach((x) => window.clearTimeout(x));
  };
}

/** One that has done its work is gone from the chart, soon after; one the user paused stays, dimmed, to be resumed. */
export const shown = (a: AlertItem, onlyActive: boolean): boolean => a.enabled || justFired(a.id) || (!onlyActive && a.status === 'paused');
