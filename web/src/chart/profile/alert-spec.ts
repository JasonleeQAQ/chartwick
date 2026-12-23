import type { Values } from '../../ui/options';
import type { ChartController } from '../controller';
import { openFor } from './day-sessions';
import type { LayerItem } from './layer';
import { autoPeriod, type PeriodConfig, type PeriodProfiles } from './periods';

/** The zone as the server knows it: it has no 'local'. */
const named = (zone: string): string => (zone === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : zone);

/**
 * What the server needs to work out the same profile (see server/internal/profile), without the level that is
 * wanted; null for one that it cannot follow: joined periods, and those before the last one that is over.
 */
export function profileInputs(c: ChartController, profiles: PeriodProfiles, o: PeriodConfig, v: Values, tf: string, item: LayerItem): Record<string, unknown> | null {
  const back = backOf(c, profiles, o, item);
  if (back === null) return null;
  const own = item.session ? (o.sessions ?? []).filter((s) => s.index === item.session?.index) : o.parts ? (o.sessions ?? []) : [];
  const rows = o.rows(0, 1);
  return {
    of: o.kind,
    period: o.period === 'auto' ? autoPeriod(c.tf) : o.period,
    ...(o.every > 1 ? { every: o.every } : {}),
    back,
    tf: tf || c.tf,
    ...(profiles.session(o) ? { session: profiles.session(o) } : {}),
    // Where the symbol has a zone, the server counts its days in the same way.
    ...(c.info?.timezone ? {} : { zone: named(c.zone()) }),
    valueArea: o.valueArea,
    ...(v.rowLayout === 'auto' ? { tick: c.tick() } : rows.rowSize ? { rowSize: rows.rowSize } : { rows: rows.rows }),
    ...(o.kind === 'tpo' ? { block: o.block } : {}),
    ...(own.length > 0
      ? { parts: own.map((s) => ({ name: s.name, start: s.start, end: s.end, zone: named(s.zone) })) }
      : o.hours === 'all'
        ? {}
        : { hours: o.hours, ...(o.hours === 'custom' ? { start: o.start, end: o.end } : {}) }),
  };
}

/** 0 for the period that runs, 1 for the one before; null for all others. */
function backOf(c: ChartController, profiles: PeriodProfiles, o: PeriodConfig, item: LayerItem): 0 | 1 | null {
  const now = c.data.last?.srcFrom;
  if (now === undefined || !item.period || profiles.isJoined(item, o)) return null;
  const key = profiles.keys(o);
  // A session that opened yesterday evening may still run.
  const open = o.parts ? (o.sessions ?? []).filter((s) => !item.session || s.index === item.session.index).map((s) => openFor(now, s)).filter((n) => n >= 0) : [];
  const running = key(open.length > 0 ? now - Math.min(...open) : now);
  const mine = key(item.period.from);
  if (mine === running) return 0;
  return mine === profiles.before(running, o) ? 1 : null;
}
