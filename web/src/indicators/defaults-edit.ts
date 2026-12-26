import type { IndicatorInstance } from '../chart/state';
import { prefs } from '../core/store';
import { all, PREF, type Kept } from './defaults';
import { keyOf } from './other-names';

/** What "save as default" keeps: everything but where the indicator stands and what it takes from others. */
const KEPT: ReadonlyArray<keyof Kept> = ['inputs', 'styles', 'tables', 'calcTf', 'waitClose', 'layer', 'scale', 'spans', 'intervals'];

export function saveDefaults(id: string, inst: IndicatorInstance): void {
  const kept = Object.fromEntries(KEPT.map((k) => [k, inst[k]]).filter(([, v]) => v !== undefined));
  prefs.set(PREF, { ...all(), [keyOf(all(), id)]: kept });
}

export function dropDefaults(id: string): void {
  const { [keyOf(all(), id)]: _, ...rest } = all();
  prefs.set(PREF, rest);
}
