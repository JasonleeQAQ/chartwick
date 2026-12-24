import type { AlertDrawing } from '../../net/types';

/** The price of a ratio of a Fibonacci drawing: as `levelPrice` in server/internal/alerts/drawing.go. */
export function ratioPrice(d: AlertDrawing, ratio: number): number {
  const [a, b, c] = d.points.map((x) => x.p);
  const log = d.logLevels && d.logScale && d.points.every((x) => x.p > 0);
  let [from, to] = c === undefined ? [b, a] : [c, log ? (c * b) / a : c + b - a];
  if (d.reverse) [from, to] = [to, from];
  return log ? from * (to / from) ** ratio : from + (to - from) * ratio;
}

/** The levels an alert waits at, any of them; null for one on a single price. */
export const anyLevels = (d: AlertDrawing | undefined): number[] | null => (d?.shape === 'levels' && d.levels?.length && d.points.length > 1 ? d.levels : null);
