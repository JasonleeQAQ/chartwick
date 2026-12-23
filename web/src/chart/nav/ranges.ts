import { isIntraday, wallClock } from '../../core/time';
import type { ChartController } from '../controller';
import { charts } from '../host';
import { RANGES, type RangeDef } from './range-list';
import { clockOf, type SessionClock } from '../sessions';

const DAY = 86_400;

/** The time to load from, roughly for trading days: they are counted once their bars are there. */
export function rangeStart(def: RangeDef, last: number, zone: string): number {
  if (def.id === 'All') return 1;
  // A day of trading starts within a day before its last bar; more of them span weekends and holidays.
  if (def.days) return last - (def.days === 1 ? 1 : def.days * 1.5 + 2) * DAY;
  const d = wallClock(last, zone);
  if (!def.months) return last - (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 1)) / 1000 - (d.getTime() / 1000) % DAY;
  // The 31st, a month earlier, is the last day of that month.
  const month = d.getUTCMonth() - def.months;
  const day = Math.min(d.getUTCDate(), new Date(Date.UTC(d.getUTCFullYear(), month + 1, 0)).getUTCDate());
  return last - (d.getTime() - Date.UTC(d.getUTCFullYear(), month, day)) / 1000;
}

/** Index of the first bar of the last n trading days. */
export function firstOfDays(times: readonly number[], n: number, clock: SessionClock): number {
  let days = 0;
  let day: number | null = null;
  for (let i = times.length - 1; i >= 0; i--) {
    const d = clock.dayAt(times[i]);
    if (d === day) continue;
    if (days === n) return i + 1;
    days++;
    day = d;
  }
  return 0;
}

async function show(c: ChartController, def: RangeDef): Promise<void> {
  if (c.tf !== def.tf || c.data.hasNewer) await c.switchTo({ tf: def.tf }, { latest: true });
  const last = c.data.last;
  // Another interval or symbol was chosen while this one was loading.
  if (!last || c.tf !== def.tf) return;
  const from = rangeStart(def, last.srcFrom, c.zone());
  await c.setVisibleTimeRange(from, last.srcFrom);
  if (c.tf !== def.tf) return;
  const n = c.data.length;
  const times = c.data.bars.map((b) => b.srcFrom);
  // Where trading never stops, a day is 24 hours, not the hours since midnight.
  const nights = def.days && c.info?.hours?.allDay ? last.srcFrom - def.days * DAY : null;
  const start = nights ?? from;
  const at = def.days && nights === null && isIntraday(def.tf) ? firstOfDays(times, def.days, clockOf(c.info)) : Math.max(0, times.findIndex((s) => s >= start));
  c.lwc.timeScale().setVisibleLogicalRange({ from: at - 0.5, to: n - 1 + Math.max(1, (n - at) * 0.03) });
}

/** Shows a range in its interval; with synced intervals the other charts follow. */
export async function showRange(c: ChartController, id: string): Promise<void> {
  const def = RANGES.find((r) => r.id === id);
  if (!def) return;
  const before = { tf: c.tf, view: c.atLatest ? null : c.visibleTimeRange() };
  c.undo.push({
    label: id,
    undo: () =>
      void c.switchTo({ tf: before.tf }, { latest: true }).then(() => {
        if (before.view) return c.setVisibleTimeRange(before.view.from, before.view.to);
        c.showLatest();
      }),
    redo: () => void show(c, def),
  });
  await show(c, def);
  charts.host?.followInterval?.(c);
}
