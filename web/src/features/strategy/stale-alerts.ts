import { deepEqual } from '../../core/equal';
import type { IndicatorInstance } from '../../chart/state';
import { sameId } from '../../indicators/other-names';
import type { AlertCondition, AlertItem, AlertOperand } from '../../net/types';
import type { StrategyProps } from './types';

type Of = Pick<IndicatorInstance, 'id' | 'inputs' | 'strategy'>;

const differs = (o: AlertOperand | undefined, i: Of): boolean =>
  o !== undefined && sameId(o.indicatorId, i.id) && deepEqual(o.inputs ?? {}, i.inputs ?? {}) && !deepEqual(o.strategy ?? {}, i.strategy ?? {});

/** Alerts on this strategy, with its inputs, that are judged with other properties than the report. */
export const staleAlerts = (list: readonly AlertItem[], i: Of, symbol: string): AlertItem[] =>
  i.id === '' ? [] : list.filter((a) => (a.watchlist || a.symbol === symbol) && a.status !== 'expired' && a.conditions.some((c) => [c.left, c.right, c.right2].some((o) => differs(o, i))));

/** The conditions with the strategy's present properties. */
export function withProps(list: readonly AlertCondition[], i: Of): AlertCondition[] {
  const put = <T extends AlertOperand | undefined>(o: T): T => {
    if (!o || !differs(o, i)) return o;
    const { strategy: _old, ...rest } = o;
    return { ...rest, ...(i.strategy ? { strategy: i.strategy satisfies StrategyProps } : {}) } as T;
  };
  return list.map((c) => ({ ...c, left: put(c.left), ...(c.right ? { right: put(c.right) } : {}), ...(c.right2 ? { right2: put(c.right2) } : {}) }));
}
