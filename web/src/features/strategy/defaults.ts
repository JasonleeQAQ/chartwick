import { prefs } from '../../core/store';
import type { StrategyProps } from './types';

const KEY = 'strategyDefaults';
const all = (): Record<string, StrategyProps> => prefs.get<Record<string, StrategyProps>>(KEY, {});

/** Properties the user keeps for every new use of a strategy. */
export const defaultProps = (id: string): StrategyProps | undefined => all()[id];

export function keepDefaultProps(id: string, props: StrategyProps | undefined): void {
  const { [id]: _old, ...rest } = all();
  prefs.set(KEY, props ? { ...rest, [id]: props } : rest);
}
