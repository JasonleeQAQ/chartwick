import { MAIN } from '../chart/panes';
import type { IndicatorInstance } from '../chart/state';
import { intervalSeconds } from '../core/time';
import { isNative } from './native/registry';
import { inSpans } from './spans';

/** Stands for the main series in the drawing order of its pane. */
export const BARS = 'bars';
export type OrderStep = 'front' | 'back' | 'forward' | 'backward';

/** Indicators computed in the browser lie behind the bars unless told otherwise, all others in front. */
const isBehind = (i: IndicatorInstance): boolean => (isNative(i.id) ? i.layer !== 1 : i.layer === -1);

/** Keys of what one pane draws, from back to front. */
export function stackOf(list: readonly IndicatorInstance[], pane: string, paneOf: (key: string) => string): string[] {
  const mine = list.filter((i) => paneOf(i.key) === pane);
  if (pane !== MAIN) return mine.map((i) => i.key);
  const behind = mine.filter(isBehind);
  return [...behind.map((i) => i.key), BARS, ...mine.filter((i) => !isBehind(i)).map((i) => i.key)];
}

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

/** Is it drawn at this interval? */
export function shownAt(i: Pick<IndicatorInstance, 'visible' | 'intervals' | 'spans'>, tf: string): boolean {
  if (!i.visible || !inSpans(i.spans, tf)) return false;
  const { from, to } = i.intervals ?? {};
  const sec = intervalSeconds(tf);
  return (!from || sec >= intervalSeconds(from)) && (!to || sec <= intervalSeconds(to));
}
