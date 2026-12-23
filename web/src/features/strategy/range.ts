import type { StrategyRun } from './api';

/** Which bars are tested: those of the chart, or a stretch of the past the server gets for it. */
export interface TestRange {
  id: 'chart' | 'd7' | 'd30' | 'd90' | 'd365' | 'all' | 'custom';
  from?: number;
  to?: number;
}

export const CHART_RANGE: TestRange = { id: 'chart' };
export const RANGE_IDS: TestRange['id'][] = ['chart', 'd7', 'd30', 'd90', 'd365', 'all'];

const DAY = 86_400;

/**
 * The run of a job over a range; `now` in Unix seconds. In a replay `run` ends with its last bar,
 * and so does every range; null when the range only begins after that.
 */
export function runOver(run: StrategyRun, range: TestRange, now: number): StrategyRun | null {
  if (range.id === 'chart') return run;
  const { limit: _limit, ...rest } = run;
  if (range.id === 'all') return rest;
  if (range.id !== 'custom') return { ...rest, from: now - Number(range.id.slice(1)) * DAY };
  if (rest.to === undefined) return { ...rest, from: range.from, to: range.to };
  if ((range.from ?? 0) > rest.to) return null;
  if ((range.to ?? Infinity) >= rest.to) return { ...rest, from: range.from };
  const { bar: _bar, until: _until, ...before } = rest;
  return { ...before, from: range.from, to: range.to };
}
