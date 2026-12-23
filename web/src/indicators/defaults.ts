import type { IndicatorInstance } from '../chart/state';
import { prefs } from '../core/store';

/** What "save as default" keeps: everything but where the indicator stands and what it takes from others. */
const KEPT = ['inputs', 'styles', 'tables', 'calcTf', 'waitClose', 'layer', 'scale', 'spans', 'intervals'] as const;
type Kept = Pick<IndicatorInstance, (typeof KEPT)[number]>;

const PREF = 'indicatorDefaults';
const all = (): Record<string, Kept> => prefs.get<Record<string, Kept>>(PREF, {});

/** The user's own defaults of an indicator; {} without any. */
export const defaultsOf = (id: string): Kept => all()[id] ?? {};
export const hasDefaults = (id: string): boolean => id in all();

export function saveDefaults(id: string, inst: IndicatorInstance): void {
  const kept = Object.fromEntries(KEPT.map((k) => [k, inst[k]]).filter(([, v]) => v !== undefined));
  prefs.set(PREF, { ...all(), [id]: kept });
}

export function dropDefaults(id: string): void {
  const { [id]: _, ...rest } = all();
  prefs.set(PREF, rest);
}
