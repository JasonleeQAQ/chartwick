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

/** Is it drawn at this interval? */
export function shownAt(i: Pick<IndicatorInstance, 'visible' | 'intervals' | 'spans'>, tf: string): boolean {
  if (!i.visible || !inSpans(i.spans, tf)) return false;
  const { from, to } = i.intervals ?? {};
  const sec = intervalSeconds(tf);
  return (!from || sec >= intervalSeconds(from)) && (!to || sec <= intervalSeconds(to));
}
