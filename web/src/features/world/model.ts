import type { QuoteItem } from '../../net/types';
import { priceNow } from '../../panels/details/price';
import type { Stats } from '../../panels/details/api';
import { GROUP_IDS, type GroupId } from './places';

export const COLS = ['last', 'chg', 'pct', '1W', '1M', 'YTD', '1Y'] as const;
export type ColId = (typeof COLS)[number];
export type SortId = ColId | 'name';
export type Values = Partial<Record<ColId, number>>;

/** Undefined while the source has not answered, null when it has nothing. */
export type Answer = Stats | null | undefined;

/** What a row says: all changes are told by the same price, so that the columns agree. */
export function valuesOf(q: QuoteItem | undefined, s: Answer): Values {
  const now = priceNow(q, s);
  if (!now || !(now.last > 0)) return {};
  const out: Values = { last: now.last };
  if (now.before) {
    out.chg = now.last - now.before;
    out.pct = 100 * (now.last / now.before - 1);
  }
  for (const span of s?.spans ?? []) {
    const id = COLS.find((c) => c === span.id);
    if (id && span.base > 0) out[id] = 100 * (now.last / span.base - 1);
  }
  return out;
}

/** No source has a price: the row is left out, and named below the table. */
export const isSilent = (q: QuoteItem | undefined, s: Answer): boolean => s !== undefined && valuesOf(q, s).last === undefined;

export interface WorldView {
  group: GroupId;
  sort: { by: SortId; up: boolean } | null;
}
export const EMPTY: WorldView = { group: 'indices', sort: null };

/** What is stored may come from another version. */
export function readView(raw: unknown): WorldView {
  const o = (raw ?? {}) as { group?: unknown; sort?: { by?: unknown; up?: unknown } | null };
  const by = (['name', ...COLS] as const).find((c) => c === o.sort?.by);
  return { group: GROUP_IDS.find((g) => g === o.group) ?? EMPTY.group, sort: by ? { by, up: o.sort?.up === true } : null };
}

/** A head goes one way, the other way, and back to the order of the page. */
export function nextSort(now: WorldView['sort'], by: SortId): WorldView['sort'] {
  const first = by === 'name';
  if (now?.by !== by) return { by, up: first };
  return now.up === first ? { by, up: !first } : null;
}

/** The symbols of a region in order; what has no value comes last either way. */
export function ordered(symbols: readonly string[], sort: WorldView['sort'], value: (symbol: string, by: SortId) => number | string | undefined): string[] {
  if (!sort) return [...symbols];
  return [...symbols].sort((a, b) => {
    const [x, y] = [value(a, sort.by), value(b, sort.by)];
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
    const d = typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : Number(x) - Number(y);
    return sort.up ? d : -d;
  });
}
