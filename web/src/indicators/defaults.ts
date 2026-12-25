import type { IndicatorInstance } from '../chart/state';
import { prefs } from '../core/store';
import { keyOf } from './other-names';

export type Kept = Pick<IndicatorInstance, 'inputs' | 'styles' | 'tables' | 'calcTf' | 'waitClose' | 'layer' | 'scale' | 'spans' | 'intervals'>;

export const PREF = 'indicatorDefaults';
export const all = (): Record<string, Kept> => prefs.get<Record<string, Kept>>(PREF, {});

/** The user's own defaults of an indicator; {} without any. */
export const defaultsOf = (id: string): Kept => all()[keyOf(all(), id)] ?? {};
export const hasDefaults = (id: string): boolean => keyOf(all(), id) in all();

