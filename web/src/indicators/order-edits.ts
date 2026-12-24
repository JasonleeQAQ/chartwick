import type { IndicatorInstance } from '../chart/state';
import { isNative } from './native/registry';
import { BARS, type OrderStep } from './order';

/** The same keys with one moved; equal content when there is nowhere to go. */
export function moveInStack(stack: readonly string[], key: string, step: OrderStep): string[] {
  const at = stack.indexOf(key);
  const rest = stack.filter((k) => k !== key);
  if (at < 0) return rest;
  const to = { front: rest.length, back: 0, forward: Math.min(at + 1, rest.length), backward: Math.max(at - 1, 0) }[step];
  rest.splice(to, 0, key);
  return rest;
}

export const canMoveInStack = (stack: readonly string[], key: string, step: OrderStep): boolean =>
  stack.includes(key) && (step === 'front' || step === 'forward' ? stack.at(-1) !== key : stack[0] !== key);

/** Writes a drawing order back: the pane's indicators swap places in the list, their layer follows the bars. */
export function applyStack(list: readonly IndicatorInstance[], stack: readonly string[]): IndicatorInstance[] {
  const bars = stack.indexOf(BARS);
  const byKey = new Map(list.map((i) => [i.key, i]));
  const next = stack
    .map((key, n) => ({ inst: byKey.get(key), behind: n < bars }))
    .filter((x): x is { inst: IndicatorInstance; behind: boolean } => x.inst !== undefined)
    .map(({ inst, behind }) => {
      const { layer: _, ...rest } = inst;
      if (behind === isNative(inst.id)) return rest;
      return { ...rest, layer: behind ? (-1 as const) : (1 as const) };
    });
  return list.map((i) => (stack.includes(i.key) ? (next.shift() ?? i) : i));
}
