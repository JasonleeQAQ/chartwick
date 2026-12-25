import { prefs } from '../../core/store';
import { keyOf } from '../../indicators/other-names';
import type { StrategyProps } from './types';

const KEY = 'strategyDefaults';
const all = (): Record<string, StrategyProps> => prefs.get<Record<string, StrategyProps>>(KEY, {});

/** Properties the user keeps for every new use of a strategy. */
export const defaultProps = (id: string): StrategyProps | undefined => all()[keyOf(all(), id)];

export function keepDefaultProps(id: string, props: StrategyProps | undefined): void {
  const key = keyOf(all(), id);
  const { [key]: _old, ...rest } = all();
  prefs.set(KEY, props ? { ...rest, [key]: props } : rest);
}
