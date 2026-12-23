import type { Unsub } from '../../core/events';
import { prefs } from '../../core/store';
import { MOST, withEntry, type Entry } from '../graphs/state';
import { COUNTRIES, isGroup, REGIONS } from './model';
import type { Continent } from './places';

export const VIEWS = ['map', 'table', 'country'] as const;
export type ViewId = (typeof VIEWS)[number];
export const RANGES = [10, 25, 0] as const;
export const SCALES = ['normal', 'indexed'] as const;
const SORTS = ['name', 'value', 'change'] as const;

export interface EconomyView {
  view: ViewId;
  /** The indicator */
  id: string;
  region: Continent | '';
  /** The countries of the picture, and the colour each keeps */
  picks: Entry[];
  /** The country whose figures are listed */
  code: string;
  years: number;
  scale: (typeof SCALES)[number];
  sort: { by: (typeof SORTS)[number]; up: boolean };
}

export const isPlace = (code: unknown): code is string => typeof code === 'string' && (isGroup(code) || COUNTRIES.includes(code));
const START = ['US', 'CN', 'DE', 'JP', 'IN'];

/** What is stored may come from another version. */
export function readEconomy(raw: unknown): EconomyView {
  const o = (raw ?? {}) as Partial<Record<keyof EconomyView, unknown>>;
  const picks: Entry[] = [];
  for (const x of Array.isArray(o.picks) ? o.picks.slice(0, 50) : START.map((id, slot) => ({ id, slot }))) {
    const { id, slot } = (x ?? {}) as Record<string, unknown>;
    if (!isPlace(id) || picks.length >= MOST || picks.some((e) => e.id === id)) continue;
    const free = Number.isInteger(slot) && (slot as number) >= 0 && (slot as number) < MOST && !picks.some((e) => e.slot === slot);
    picks.push(free ? { id, slot: slot as number } : (withEntry(picks, id).at(-1) as Entry));
  }
  const sort = (o.sort ?? {}) as { by?: unknown; up?: unknown };
  return {
    view: VIEWS.find((x) => x === o.view) ?? 'map',
    id: typeof o.id === 'string' && /^[a-z0-9-]{1,30}$/.test(o.id) ? o.id : 'gdp',
    region: REGIONS.find((x) => x === o.region) ?? '',
    picks,
    code: isPlace(o.code) ? o.code : 'US',
    years: RANGES.find((x) => x === o.years) ?? 25,
    scale: SCALES.find((x) => x === o.scale) ?? 'normal',
    sort: { by: SORTS.find((x) => x === sort.by) ?? 'value', up: sort.up === true },
  };
}

const KEY = 'economy.view';
export const economy = {
  get: (): EconomyView => readEconomy(prefs.get<unknown>(KEY, undefined)),
  set: (part: Partial<EconomyView>): void => prefs.set(KEY, { ...economy.get(), ...part }),
  on: (fn: () => void): Unsub => prefs.on(KEY, fn),
};
